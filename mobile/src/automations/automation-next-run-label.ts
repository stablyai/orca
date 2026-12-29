import type { Translate } from '../i18n/mobile-i18n'
import { hasAutomationSchedule } from '../../../src/shared/automation-event-triggers'
import { waitRunsAt } from '../../../src/shared/automation-once'
import type { MobileAutomation } from './automation-reply-schema'
import { automationDate } from './automation-run-presentation'

type NextRunFields = Pick<MobileAutomation, 'enabled' | 'nextRunAt' | 'dtstart'> &
  Parameters<typeof waitRunsAt>[0]

/** Why an automation that is on won't run, in the desktop list's words. */
export function automationBotPausedLabel(bot: string, t: Translate): string {
  return t('automations.botPaused', '{{bot}} is paused', { bot })
}

const DAY_MS = 24 * 60 * 60 * 1000

function localDay(timestamp: number): number {
  const date = new Date(timestamp)
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS
}

/** The next run in the phone's words: today, tomorrow, a weekday this week, else its date. */
export function automationNextRunShortLabel(
  automation: NextRunFields,
  t: Translate,
  intlLocale: string,
  /** The paused bot stopping it. */
  pausedBot?: string,
  now = Date.now()
): string {
  if (!automation.enabled) {
    return t('automations.mobile.noNextScheduledRun', 'No next scheduled run')
  }
  if (pausedBot) {
    return automationBotPausedLabel(pausedBot, t)
  }
  // A wait or an events-only automation keeps a schedule no Orca reaches.
  const dueAt = hasAutomationSchedule(automation) ? automation.nextRunAt : waitRunsAt(automation)
  if (dueAt === undefined) {
    return t('automations.botEvents.nextRun', 'Runs on events')
  }
  // A passed next run waits on its scheduler; its date would read as history.
  if (dueAt <= now) {
    return t('automations.mobile.nextRunDue', 'Due')
  }
  const at = new Date(dueAt)
  const time = new Intl.DateTimeFormat(intlLocale, { hour: 'numeric', minute: '2-digit' }).format(
    at
  )
  const days = localDay(dueAt) - localDay(now)
  if (days === 0) {
    return t('automations.mobile.nextRunToday', 'Next run today at {{time}}', { time })
  }
  if (days === 1) {
    return t('automations.mobile.nextRunTomorrow', 'Next run tomorrow at {{time}}', {
      time
    })
  }
  if (days > 1 && days < 7) {
    return t('automations.mobile.nextRunWeekday', 'Next run {{day}} at {{time}}', {
      day: new Intl.DateTimeFormat(intlLocale, { weekday: 'long' }).format(at),
      time
    })
  }
  return t('automations.mobile.nextRunDate', 'Next run {{date}}', {
    date: automationDate(dueAt, t, intlLocale)
  })
}
