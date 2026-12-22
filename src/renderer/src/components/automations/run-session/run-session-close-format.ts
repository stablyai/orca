import {
  exactRunSessionDurationPart,
  runSessionDurationPart,
  type AutomationRunSessionClose,
  type AutomationRunSessionState,
  type RunSessionTimerView
} from '../../../../../shared/automations/history/automation-run-session'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { formatUiNarrowDuration } from '@/i18n/relative-time-format'

export function formatRunSessionDuration(ms: number, intlLocale?: string): string {
  const part = runSessionDurationPart(ms)
  return formatUiNarrowDuration(part.value, part.unit, intlLocale)
}

function formatRunSessionLimit(ms: number, intlLocale?: string): string {
  const part = exactRunSessionDurationPart(ms)
  return formatUiNarrowDuration(part.value, part.unit, intlLocale)
}

/** A timeout choice; 0 is Never. */
export function formatRunSessionMinutes(
  minutes: number,
  t: Translate = translate,
  intlLocale?: string
): string {
  return minutes === 0
    ? t('auto.components.automations.runSession.never', 'Never')
    : formatRunSessionLimit(minutes * 60_000, intlLocale)
}

/** e.g. "Idle 14h / 24h" or "Waiting for you 2d / 5d". */
export function formatRunSessionTimer(
  view: RunSessionTimerView,
  t: Translate = translate,
  intlLocale?: string
): string {
  const elapsed = formatRunSessionDuration(view.elapsedMs, intlLocale)
  if (view.limitMs === undefined) {
    return view.phase === 'idle'
      ? t('auto.components.automations.runSession.idleElapsed', 'Idle {{elapsed}}', { elapsed })
      : t('auto.components.automations.runSession.waitingElapsed', 'Waiting for you {{elapsed}}', {
          elapsed
        })
  }
  const values = {
    elapsed,
    limit:
      view.limitMs === null
        ? t('auto.components.automations.runSession.never', 'Never')
        : formatRunSessionLimit(view.limitMs, intlLocale)
  }
  return view.phase === 'idle'
    ? t('auto.components.automations.runSession.idleTimer', 'Idle {{elapsed}} / {{limit}}', values)
    : t(
        'auto.components.automations.runSession.waitingTimer',
        'Waiting for you {{elapsed}} / {{limit}}',
        values
      )
}

/** Why a run has no live session any more, or why Orca keeps it open. */
export function formatRunSessionOutcome(
  session: AutomationRunSessionState | undefined,
  t: Translate = translate
): string | null {
  if (session?.phase === 'interactive') {
    return t('auto.components.automations.runSession.interactive', 'Kept open: you typed in it')
  }
  if (session?.phase !== 'closed') {
    return null
  }
  if (session.closedReason === 'next_run') {
    return t(
      'auto.components.automations.runSession.closedNextRun',
      'Session closed when the next run started'
    )
  }
  if (session.closedReason === 'waiting') {
    return t(
      'auto.components.automations.runSession.closedWaiting',
      'Session closed after waiting for you'
    )
  }
  return session.closedReason === 'idle'
    ? t('auto.components.automations.runSession.closedIdle', 'Session closed after being idle')
    : t('auto.components.automations.runSession.closed', 'Session closed')
}

/** An automation's own choice, e.g. "Idle 2h · Waiting for you: Settings default". */
export function formatRunSessionPolicy(
  close: AutomationRunSessionClose | undefined,
  t: Translate = translate,
  intlLocale?: string
): string {
  const value = (minutes: number | undefined): string =>
    minutes === undefined
      ? t('auto.components.automations.runSession.settingsDefault', 'Settings default')
      : formatRunSessionMinutes(minutes, t, intlLocale)
  const parts = [
    t('auto.components.automations.runSession.idlePolicy', 'Idle: {{value}}', {
      value: value(close?.idleMinutes)
    }),
    t('auto.components.automations.runSession.waitingPolicy', 'Waiting for you: {{value}}', {
      value: value(close?.waitingMinutes)
    })
  ]
  if (close?.keepPreviousRunSession) {
    parts.push(
      t(
        'auto.components.automations.runSession.keepsPrevious',
        'keeps the previous run’s terminal or chat'
      )
    )
  }
  return parts.join(' · ')
}

/** The detail row for an automation's own run-session close; bots have none. */
export function runSessionDetailRows(
  automation: Pick<Automation, 'bot' | 'runSessionClose'>,
  t: Translate,
  intlLocale?: string
) {
  return automation.bot
    ? []
    : [
        {
          key: 'runSession',
          label: t('auto.components.automations.runSession.fieldLabel', 'Close run session'),
          value: formatRunSessionPolicy(automation.runSessionClose, t, intlLocale)
        }
      ]
}
