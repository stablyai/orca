import { AUTOMATION_RUN_FAILURE_COPY as EN } from '../../../src/shared/automations/history/automation-run-failure-copy'
import type { Translate } from '../i18n/mobile-i18n'
import type { MobileAutomationRun } from './automation-reply-schema'

type FleetRunFailureCode =
  | 'fleetNeedsProject'
  | 'fleetNotPlaced'
  | 'fleetWorkerLost'
  | 'fleetWorkerFailed'

// null = unusable params; caller shows the stored English `error`.
export const FLEET_RUN_FAILURE_COPY: Record<
  FleetRunFailureCode,
  (params: MobileAutomationRun['errorParams'], t: Translate) => string | null
> = {
  fleetNeedsProject: (_params, t) =>
    t('automations.runFailures.fleetNeedsProject', EN.fleetNeedsProject),
  fleetNotPlaced: (params, t) => {
    const reason = params?.reason
    return typeof reason === 'string'
      ? t('automations.runFailures.fleetNotPlaced', EN.fleetNotPlaced, { reason })
      : null
  },
  fleetWorkerLost: (params, t) => {
    const host = params?.host
    return typeof host === 'string'
      ? t('automations.runFailures.fleetWorkerLost', EN.fleetWorkerLost, { host })
      : null
  },
  fleetWorkerFailed: (params, t) => {
    const host = params?.host
    const reason = params?.reason
    return typeof host === 'string' && typeof reason === 'string'
      ? t('automations.runFailures.fleetWorkerFailed', EN.fleetWorkerFailed, { host, reason })
      : null
  }
}

/** Where a fleet run ran, as the desktop says it: "Fleet worker vm-2 (after pod-1 was lost)". */
export function automationRunRanOnText(
  ranOn: MobileAutomationRun['ranOn'],
  t: Translate
): string | null {
  if (!ranOn) {
    return null
  }
  const where = t('automations.mobile.ranOnHost', 'Fleet worker {{host}}', { host: ranOn.host })
  const lost = ranOn.lostOn ?? []
  return lost.length > 0
    ? `${where} ${t('automations.mobile.ranOnAfterLost', '(after {{lost}} was lost)', {
        lost: lost.join(', ')
      })}`
    : where
}
