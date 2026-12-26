import type {
  AutomationRunSessionClose,
  AutomationRunSessionState
} from '../../../src/shared/automations/history/automation-run-session'
import {
  exactRunSessionDurationPart,
  runSessionDurationPart,
  runSessionTimerView
} from '../../../src/shared/automations/history/automation-run-session'
import type { Translate } from '../i18n/mobile-i18n'

function duration(ms: number, intlLocale: string, exact = false): string {
  const part = exact ? exactRunSessionDurationPart(ms) : runSessionDurationPart(ms)
  return new Intl.NumberFormat(intlLocale, {
    style: 'unit',
    unit: part.unit,
    unitDisplay: 'narrow'
  }).format(part.value)
}

function minutesLabel(minutes: number | undefined, t: Translate, intlLocale: string): string {
  if (minutes === undefined) {
    return t('automations.mobile.runSession.settingsDefault', 'Settings default')
  }
  return minutes === 0
    ? t('automations.mobile.runSession.never', 'Never')
    : duration(minutes * 60_000, intlLocale, true)
}

/** The same words as desktop: "Idle 14h / 24h", "Waiting for you 2d / 5d", or why it closed. */
export function mobileRunSessionText(
  session: AutomationRunSessionState | undefined,
  now: number,
  t: Translate,
  intlLocale: string
): string | null {
  const view = runSessionTimerView(session, now)
  if (view) {
    const elapsed = duration(view.elapsedMs, intlLocale)
    if (view.limitMs === undefined) {
      return view.phase === 'idle'
        ? t('automations.mobile.runSession.idleElapsed', 'Idle {{elapsed}}', { elapsed })
        : t('automations.mobile.runSession.waitingElapsed', 'Waiting for you {{elapsed}}', {
            elapsed
          })
    }
    const values = {
      elapsed,
      limit:
        view.limitMs === null
          ? t('automations.mobile.runSession.never', 'Never')
          : duration(view.limitMs, intlLocale, true)
    }
    return view.phase === 'idle'
      ? t('automations.mobile.runSession.idleTimer', 'Idle {{elapsed}} / {{limit}}', values)
      : t(
          'automations.mobile.runSession.waitingTimer',
          'Waiting for you {{elapsed}} / {{limit}}',
          values
        )
  }
  if (session?.phase === 'interactive') {
    return t('automations.mobile.runSession.interactive', 'Kept open: you typed in it')
  }
  if (session?.phase !== 'closed') {
    return null
  }
  if (session.closedReason === 'next_run') {
    return t(
      'automations.mobile.runSession.closedNextRun',
      'Session closed when the next run started'
    )
  }
  if (session.closedReason === 'waiting') {
    return t('automations.mobile.runSession.closedWaiting', 'Session closed after waiting for you')
  }
  return session.closedReason === 'idle'
    ? t('automations.mobile.runSession.closedIdle', 'Session closed after being idle')
    : t('automations.mobile.runSession.closed', 'Session closed')
}

/** An automation's own choice, e.g. "Idle: 2h · Waiting for you: Settings default". */
export function mobileRunSessionPolicyText(
  close: AutomationRunSessionClose | undefined,
  t: Translate,
  intlLocale: string
): string {
  const parts = [
    t('automations.mobile.runSession.idlePolicy', 'Idle: {{value}}', {
      value: minutesLabel(close?.idleMinutes, t, intlLocale)
    }),
    t('automations.mobile.runSession.waitingPolicy', 'Waiting for you: {{value}}', {
      value: minutesLabel(close?.waitingMinutes, t, intlLocale)
    })
  ]
  if (close?.keepPreviousRunSession) {
    parts.push(
      t('automations.mobile.runSession.keepsPrevious', 'keeps the previous run’s terminal or chat')
    )
  }
  return parts.join(' · ')
}
