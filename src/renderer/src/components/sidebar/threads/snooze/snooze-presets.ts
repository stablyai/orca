import {
  snoozeDateAt,
  threadSnoozeChoices,
  type ThreadSnoozeChoiceId
} from '#shared/threads/thread-snooze-choices'
import type { Translate } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'

const MINUTE_MS = 60_000
const DAY_MINUTES = 24 * 60

// Formatter caches key on option identity.
const TIME: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }
const DATE_TIME: Intl.DateTimeFormatOptions = {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  ...TIME
}

/** Soonest first. `until` takes the time of the pick, so an hour counts from there. */
export function snoozeChoices(
  opened: Date,
  t: Translate
): { label: string; until: (now: Date) => number }[] {
  const hours = (count: number) =>
    t('threads.snooze.forHours', '{{count}} hours', {
      count,
      defaultValue_one: '{{count}} hour'
    })
  const labels: Record<ThreadSnoozeChoiceId, () => string> = {
    'quarter-hour': () => t('threads.snooze.quarterHour', '15 minutes'),
    hour: () => hours(1),
    'three-hours': () => hours(3),
    tomorrow: () => t('threads.snooze.tomorrow', 'Tomorrow'),
    'next-week': () => t('threads.snooze.nextWeek', 'Next week')
  }
  return threadSnoozeChoices(opened).map(({ id, until }) => ({ label: labels[id](), until }))
}

/** By date, so tomorrow at 9:00 is one day away also before 9:00 today. */
function daysBetween(now: number, until: number): number {
  const [from, to] = [new Date(now), new Date(until)].map((date) =>
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
  )
  return Math.max(1, (to! - from!) / (DAY_MINUTES * MINUTE_MS))
}

/** "in 3h", so it does not read as an age. */
export function snoozeWakeLabel(until: number, now: number, t: Translate): string {
  if (until <= now) {
    return t('threads.snooze.now', 'now')
  }
  // Clock minutes: `now` ticks coarsely, and durations keep their seconds.
  const minutes = Math.max(1, Math.floor(until / MINUTE_MS) - Math.floor(now / MINUTE_MS))
  if (minutes < 60) {
    return t('threads.snooze.inMinutes', 'in {{minutes}}m', { minutes })
  }
  return minutes < DAY_MINUTES
    ? t('threads.snooze.inHours', 'in {{hours}}h', { hours: Math.ceil(minutes / 60) })
    : t('threads.snooze.inDays', 'in {{days}}d', {
        days: daysBetween(now, until)
      })
}

export const nextFullHour = (now: Date): Date => snoozeDateAt(now, 0, now.getHours() + 1)

/** "6:00 PM" today, else "Tue, Dec 29, 9:00 AM". */
export function customSnoozeLabel(until: number, now: number): string {
  const today = new Date(until).toDateString() === new Date(now).toDateString()
  return uiDateTimeFormat(today ? TIME : DATE_TIME).format(until)
}
