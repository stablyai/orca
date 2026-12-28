import type { Translate } from '../i18n/mobile-i18n'
import { hasAutomationSchedule } from '../../../src/shared/automation-event-triggers'
import { waitRunsAt } from '../../../src/shared/automation-once'
import { shownNextRunAt } from '../../../src/shared/automations/scheduling/automation-schedule-spread'
import type { MobileAutomation } from './automation-reply-schema'
import { automationDate } from './automation-run-presentation'

type NextRunFields = Pick<MobileAutomation, 'enabled' | 'nextRunAt' | 'dtstart'> &
  Parameters<typeof waitRunsAt>[0]

const DAY_MS = 24 * 60 * 60 * 1000

function localDay(timestamp: number): number {
  const date = new Date(timestamp)
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS
}

/** When it next runs; a wait or an events-only automation keeps a schedule no Orca reaches. */
export function automationDueAt(automation: NextRunFields): number | undefined {
  return hasAutomationSchedule(automation) ? automation.nextRunAt : waitRunsAt(automation)
}

/** The next run in the phone's words: today, tomorrow, a weekday this week, else its date. */
export function automationNextRunShortLabel(
  automation: NextRunFields,
  t: Translate,
  intlLocale: string,
  now = Date.now()
): string {
  if (!automation.enabled) {
    return t('automations.mobile.noNextScheduledRun', 'No next scheduled run')
  }
  const dueAt = automationDueAt(automation)
  if (dueAt === undefined) {
    return t('automations.botEvents.nextRun', 'Runs on events')
  }
  const runAt = shownNextRunAt(dueAt, now)
  const at = new Date(runAt)
  const time = new Intl.DateTimeFormat(intlLocale, { hour: 'numeric', minute: '2-digit' }).format(
    at
  )
  const days = localDay(runAt) - localDay(now)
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
    date: automationDate(runAt, t, intlLocale)
  })
}

/** A date and time without the year when it is this year: "Dec 18, 9:00 AM". */
export function automationShortDate(at: number, intlLocale: string, now = Date.now()): string {
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear()
  return new Intl.DateTimeFormat(intlLocale, {
    ...(sameYear ? {} : { year: 'numeric' }),
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  }).format(at)
}

/** When it next runs, for a row whose group already says it is upcoming: "Today 11:51 PM". */
export function automationNextRunWhen(
  automation: NextRunFields,
  t: Translate,
  intlLocale: string,
  now = Date.now()
): string {
  const dueAt = automation.enabled ? automationDueAt(automation) : undefined
  if (dueAt === undefined) {
    return automationNextRunShortLabel(automation, t, intlLocale, now)
  }
  const runAt = shownNextRunAt(dueAt, now)
  const time = new Intl.DateTimeFormat(intlLocale, { hour: 'numeric', minute: '2-digit' }).format(
    runAt
  )
  const days = localDay(runAt) - localDay(now)
  if (days === 0) {
    return t('automations.mobile.whenToday', 'Today {{time}}', { time })
  }
  if (days === 1) {
    return t('automations.mobile.whenTomorrow', 'Tomorrow {{time}}', { time })
  }
  if (days > 1 && days < 7) {
    return t('automations.mobile.whenWeekday', '{{day}} {{time}}', {
      day: new Intl.DateTimeFormat(intlLocale, { weekday: 'long' }).format(runAt),
      time
    })
  }
  return automationShortDate(runAt, intlLocale, now)
}
