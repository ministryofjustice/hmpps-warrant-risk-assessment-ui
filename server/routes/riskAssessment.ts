import { Router } from 'express'
import { AuthenticationClient } from '@ministryofjustice/hmpps-auth-clients'
import AuditService, { Page } from '../services/auditService'

import WarrantRiskAssessmentApiClient, { WarrantRiskAssessment } from '../data/warrantRiskAssessmentApiClient'
import NDeliusIntegrationApiClient, { IntegrationError, RiskAssessment } from '../data/ndeliusIntegrationApiClient'
import { ErrorMessages } from '../data/uiModels'
import { handleIntegrationErrors } from '../utils/utils'
import CommonUtils from '../services/commonUtils'
import AssessRiskAndNeedsApiClient, {
  AllRoshRisk,
  AssessmentNeeds,
  AssessmentOffence,
} from '../data/assessRiskAndNeedsApiClient'
import { toFullUserDate } from '../utils/dateUtils'

interface DisplayField {
  label: string | null | undefined
  value: string | null | undefined
}

export default function riskAssessmentRoutes(
  router: Router,
  auditService: AuditService,
  authenticationClient: AuthenticationClient,
  commonUtils: CommonUtils,
): Router {
  const currentPage = 'risk-assessment'
  const riskGroups = [
    { label: 'Risk to children', group: 'Children' },
    { label: 'Risk to known adult', group: 'Known Adult' },
    { label: 'Risk to staff', group: 'Staff' },
    { label: 'Risk to public', group: 'Public' },
  ]

  router.get('/risk-assessment/:id', async (req, res) => {
    await auditService.logPageView(Page.RISK_ASSESSMENT, { who: res.locals.user.username, correlationId: req.id })
    const warrantRiskAssessmentApiClient = new WarrantRiskAssessmentApiClient(authenticationClient)
    const ndeliusIntegrationApiClient = new NDeliusIntegrationApiClient(authenticationClient)
    const arnsApiClient = new AssessRiskAndNeedsApiClient(authenticationClient)
    const warrantRiskAssessmentId: string = req.params.id
    const callingScreen: string = req.query.returnTo as string
    let warrantRiskAssessment: WarrantRiskAssessment
    let arnsRiskAssessment: AllRoshRisk
    let arnsAssessmentOffence: AssessmentOffence
    let arnsNeeds: AssessmentNeeds
    let deliusRiskAssessment: RiskAssessment

    try {
      warrantRiskAssessment = await warrantRiskAssessmentApiClient.getWarrantRiskAssessmentById(
        warrantRiskAssessmentId,
        res.locals.user.username,
      )
      if (Object.keys(warrantRiskAssessment).length === 0) {
        const errorMessages: ErrorMessages = {}
        errorMessages.genericErrorMessage = {
          text: 'The document has not been found or has been deleted. An error has been logged. 404',
        }
        res.render(`pages/detailed-error`, { errorMessages })
        return
      }
    } catch (error) {
      const errorMessages: ErrorMessages = handleIntegrationErrors(error, 'Warrant Risk Assessment')
      const httpError: IntegrationError = error as unknown as IntegrationError
      // Navigate to the detailed error page on 400
      if (httpError.responseStatus === 400) {
        res.render(`pages/detailed-error`, { errorMessages })
        return
      }

      // Navigate to the detailed error page on 404
      if (httpError.responseStatus === 404) {
        res.render(`pages/detailed-error`, { errorMessages })
        return
      }

      const showEmbeddedError = true
      res.render(`pages/risk-assessment`, { errorMessages, showEmbeddedError })
      return
    }

    const handleArns404 = <T>(error: unknown, fallback: T): T => {
      const httpError = error as IntegrationError
      if (httpError.responseStatus === 404) {
        return fallback
      }
      throw error
    }

    try {
      arnsRiskAssessment = await arnsApiClient
        .getRisksFullText(warrantRiskAssessment.crn, res.locals.user.token)
        .catch(error => handleArns404(error, {} as AllRoshRisk))

      arnsAssessmentOffence = await arnsApiClient
        .getAssessmentOffences(warrantRiskAssessment.crn, res.locals.user.token)
        .catch(error =>
          handleArns404(error, {
            crn: warrantRiskAssessment.crn,
            limitedAccessOffender: false,
            assessments: [],
          } as AssessmentOffence),
        )

      arnsNeeds = await arnsApiClient.getNeeds(warrantRiskAssessment.crn, res.locals.user.token).catch(error =>
        handleArns404(error, {
          identifiedNeeds: [],
          notIdentifiedNeeds: [],
          unansweredNeeds: [],
        } as AssessmentNeeds),
      )
    } catch (error) {
      const errorMessages: ErrorMessages = handleIntegrationErrors(error, 'ARNS')
      const httpError: IntegrationError = error as unknown as IntegrationError

      // take the user to detailed error page for 400 type errors
      if (httpError.responseStatus === 400) {
        res.render(`pages/detailed-error`, { errorMessages })
        return
      }

      // stay on the current page for 500 errors
      if (httpError.responseStatus === 500) {
        const showEmbeddedError = true
        res.render(`pages/risk-assessment`, { errorMessages, showEmbeddedError })
        return
      }
      res.render(`pages/detailed-error`, { errorMessages })
      return
    }

    try {
      // get registration details from integration service
      deliusRiskAssessment = await ndeliusIntegrationApiClient.getRiskAssessment(
        warrantRiskAssessment.crn,
        res.locals.user.username,
      )
    } catch (error) {
      // get risk assessment from assess risk and needs service
      const errorMessages: ErrorMessages = handleIntegrationErrors(error, 'NDelius Integration')

      const httpError: IntegrationError = error as unknown as IntegrationError
      // take the user to detailed error page for 400 type errors
      if (httpError.responseStatus === 400) {
        res.render(`pages/detailed-error`, { errorMessages })
        return
      }
      // stay on the current page for 500 errors
      if (httpError.responseStatus === 500) {
        const showEmbeddedError = true
        res.render(`pages/information`, { errorMessages, showEmbeddedError })
        return
      }
      res.render(`pages/detailed-error`, { errorMessages })
      return
    }

    if (await commonUtils.redirectRequired(warrantRiskAssessment, warrantRiskAssessmentId, res, authenticationClient))
      return

    const mappaInfo = generateMappaInfo(deliusRiskAssessment)
    const mappaSelection = warrantRiskAssessment.subjectOfMappaProcedures ?? (mappaInfo.length > 0 ? true : null)
    const seriousHarmInfo = generateSeriousHarmInfo(arnsRiskAssessment)
    const seriousHarmSelection = warrantRiskAssessment.highRiskOfSeriousHarm
    const abscondingInfo = generateAbscondInfo(arnsRiskAssessment)
    const abscondingSelection = warrantRiskAssessment.highRiskOfAbsconding
    const vulnerableInfo = generateVulnerabilityInfo(arnsRiskAssessment)
    const vulnerableSelection = warrantRiskAssessment.vulnerable
    const weaponInfo = generateWeaponInfo(arnsAssessmentOffence)
    const weaponSelection = warrantRiskAssessment.carryOrUseWeapons
    const policeInfo = generatePoliceInfo(arnsRiskAssessment)
    const policeSelection = warrantRiskAssessment.assaultingPolice
    const drugInfo = generateDrugInformation(arnsNeeds)
    const drugSelection = warrantRiskAssessment.misuseDrugsAndAlcohol

    res.render('pages/risk-assessment', {
      warrantRiskAssessment,
      warrantRiskAssessmentId,
      currentPage,
      callingScreen,
      mappaInfo,
      mappaSelection,
      seriousHarmInfo,
      seriousHarmSelection,
      abscondingInfo,
      abscondingSelection,
      vulnerableInfo,
      vulnerableSelection,
      weaponInfo,
      weaponSelection,
      policeInfo,
      policeSelection,
      drugInfo,
      drugSelection,
    })
  })

  router.post('/risk-assessment/:id', async (req, res) => {
    await auditService.logPageView(Page.RISK_ASSESSMENT, { who: res.locals.user.username, correlationId: req.id })
    const warrantRiskAssessmentApiClient = new WarrantRiskAssessmentApiClient(authenticationClient)
    const warrantRiskAssessmentId: string = req.params.id
    const callingScreen: string = req.query.returnTo as string
    let warrantRiskAssessment: WarrantRiskAssessment

    try {
      warrantRiskAssessment = await warrantRiskAssessmentApiClient.getWarrantRiskAssessmentById(
        warrantRiskAssessmentId,
        res.locals.user.username,
      )
      if (Object.keys(warrantRiskAssessment).length === 0) {
        const errorMessages: ErrorMessages = {}
        errorMessages.genericErrorMessage = {
          text: 'The document has not been found or has been deleted. An error has been logged. 404',
        }
        res.render(`pages/detailed-error`, { errorMessages })
        return
      }
    } catch (error) {
      const errorMessages: ErrorMessages = handleIntegrationErrors(error, 'Warrant Risk Assessment')

      const httpError: IntegrationError = error as unknown as IntegrationError

      // Navigate to the detailed error page on 400
      if (httpError.responseStatus === 400) {
        res.render(`pages/detailed-error`, { errorMessages })
        return
      }

      // Navigate to the detailed error page on 404
      if (httpError.responseStatus === 404) {
        res.render(`pages/detailed-error`, { errorMessages })
        return
      }

      const showEmbeddedError = true
      res.render(`pages/risk-assessment`, { errorMessages, showEmbeddedError })
      return
    }

    if (await commonUtils.redirectRequired(warrantRiskAssessment, warrantRiskAssessmentId, res, authenticationClient))
      return

    warrantRiskAssessment.subjectOfMappaProcedures = mapYesNoToBooleanOrNull(req.body.mappaRadio)
    warrantRiskAssessment.highRiskOfSeriousHarm = mapYesNoToBooleanOrNull(req.body.seriousHarmRadio)
    warrantRiskAssessment.highRiskOfAbsconding = mapYesNoToBooleanOrNull(req.body.abscondRadio)
    warrantRiskAssessment.vulnerable = mapYesNoToBooleanOrNull(req.body.vulnerableRadio)
    warrantRiskAssessment.carryOrUseWeapons = mapYesNoToBooleanOrNull(req.body.weaponRadio)
    warrantRiskAssessment.assaultingPolice = mapYesNoToBooleanOrNull(req.body.policeRadio)
    warrantRiskAssessment.misuseDrugsAndAlcohol = mapYesNoToBooleanOrNull(req.body.drugMisuseRadio)

    warrantRiskAssessment.warrantExecutedBy =
      warrantRiskAssessment.subjectOfMappaProcedures ||
      warrantRiskAssessment.highRiskOfSeriousHarm ||
      warrantRiskAssessment.highRiskOfAbsconding ||
      warrantRiskAssessment.vulnerable
        ? 'Police Officer'
        : 'Enforcement Officer'

    if (req.body.action === 'refreshFromNdelius') {
      // redirect to warning details to force a reload
      res.redirect(`/risk-assessment/${warrantRiskAssessmentId}`)
    } else {
      warrantRiskAssessment.riskAssessmentSaved = true
      await warrantRiskAssessmentApiClient.updateWarrantRiskAssessment(
        warrantRiskAssessmentId,
        warrantRiskAssessment,
        res.locals.user.username,
      )

      // if the user selected saveProgressAndClose then send a close back to the client
      if (req.body.action === 'saveProgressAndClose') {
        res.send(
          `<p>You can now safely close this window</p><script nonce="${res.locals.cspNonce}">window.close()</script>`,
        )
      } else if (callingScreen && callingScreen === 'check-your-answers') {
        res.redirect(`/check-your-answers/${req.params.id}`)
      } else {
        res.redirect(`/risk-summary/${warrantRiskAssessmentId}`)
      }
    }
  })

  function generateDrugInformation(needs: AssessmentNeeds): DisplayField[] {
    const drugAssessmentNeed = needs?.identifiedNeeds?.find(need => need.section === 'DRUG_MISUSE')
    if (drugAssessmentNeed != null) {
      return [
        { label: 'Name', value: drugAssessmentNeed.name },
        { label: 'Risk of harm', value: drugAssessmentNeed.riskOfHarm ? 'Yes' : 'No' },
        { label: 'Risk of reoffending', value: drugAssessmentNeed.riskOfReoffending ? 'Yes' : 'No' },
        { label: 'Score', value: String(drugAssessmentNeed.score ?? '') },
      ]
    }
    return []
  }

  function mapYesNoToBooleanOrNull(value: string): boolean | null {
    if (value === 'Yes') {
      return true
    }

    if (value === 'No') {
      return false
    }

    return null
  }

  function generatePoliceInfo(risks: AllRoshRisk): DisplayField[] {
    const risk = risks.summary?.riskInCommunity
    if (risk != null) {
      return generateRiskLevelFields(risk, false)
    }
    return []
  }

  function generateWeaponInfo(offence: AssessmentOffence): DisplayField[] {
    if (offence.assessments != null) {
      const displayFieldList: DisplayField[] = []
      offence.assessments.forEach(assessment => {
        displayFieldList.push(
          { label: 'Pattern of offending', value: assessment.patternOfOffending },
          { label: 'Offence involved', value: assessment.offenceInvolved?.join(', ') },
          { label: 'Specific weapon', value: assessment.specificWeapon },
        )
      })
      return displayFieldList
    }
    return []
  }

  function generateVulnerabilityInfo(risks: AllRoshRisk): DisplayField[] {
    const vulnerability = risks.riskToSelf?.vulnerability
    if (vulnerability != null) {
      return [
        { label: 'Risk', value: vulnerability.risk },
        { label: 'Previous', value: vulnerability.previous },
        { label: 'Previous concerns notes', value: vulnerability.previousConcernsText },
        { label: 'Current', value: vulnerability.current },
        { label: 'Current concerns notes', value: vulnerability.currentConcernsText },
      ]
    }
    return []
  }

  function generateAbscondInfo(risks: AllRoshRisk): DisplayField[] {
    const abscond = risks.otherRisks?.escapeOrAbscond
    if (abscond != null) {
      return [{ label: 'Escape or abscond risk', value: abscond }]
    }
    return []
  }

  function generateSeriousHarmInfo(risks: AllRoshRisk): DisplayField[] {
    const selfHarm = risks.riskToSelf?.selfHarm
    const riskInCommunity = risks.summary?.riskInCommunity
    const riskInCustody = risks.summary?.riskInCustody
    const displayFields: DisplayField[] = []

    if (selfHarm != null) {
      displayFields.push(
        { label: 'Risk', value: selfHarm.risk },
        { label: 'Previous', value: selfHarm.previous },
        { label: 'Previous concerns notes', value: selfHarm.previousConcernsText },
        { label: 'Current', value: selfHarm.current },
        { label: 'Current concerns notes', value: selfHarm.currentConcernsText },
      )
    }

    if (riskInCommunity != null) {
      displayFields.push({ label: 'Risk in community', value: '' }, ...generateRiskLevelFields(riskInCommunity, false))
    }

    if (riskInCustody != null) {
      displayFields.push({ label: 'Risk in custody', value: '' }, ...generateRiskLevelFields(riskInCustody, true))
    }

    return displayFields
  }

  function generateRiskLevelFields(risk: Partial<Record<string, string[]>>, includePrisoners: boolean): DisplayField[] {
    const groups = includePrisoners ? [...riskGroups, { label: 'Risk to prisoners', group: 'Prisoners' }] : riskGroups

    return groups.map(({ label, group }) => ({
      label,
      value: toRiskValueString(Object.entries(risk).find(([_, people]) => people?.includes(group))?.[0]),
    }))
  }

  function generateMappaInfo(riskAssessment: RiskAssessment): DisplayField[] {
    const { mappaRegistration } = riskAssessment
    if (mappaRegistration != null) {
      const formattedDate = toFullUserDate(mappaRegistration.startDate)
      return [
        { label: 'MAPPA category', value: mappaRegistration.category?.description },
        { label: 'Date', value: formattedDate },
      ]
    }
    return []
  }

  function toRiskValueString(riskValue?: string | null): string {
    if (riskValue == null) {
      return ''
    }

    const riskValueMap: Record<string, string> = {
      HIGH: 'High',
      MEDIUM: 'Medium',
      LOW: 'Low',
      VERY_HIGH: 'Very high',
    }

    const sentenceCase = riskValue.charAt(0).toUpperCase() + riskValue.slice(1).toLowerCase()
    return riskValueMap[riskValue] ?? sentenceCase
  }

  return router
}
