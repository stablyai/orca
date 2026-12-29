import type { Translate } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MINUTES = 24 * 60
const MORNING_HOUR = 9

// Formatter caches key on option identity.
const TIME: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }
const DATE_TIME: Intl.DateTimeFormatOptions = {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  ...TIME
}

// One constructor call: stepping a Date that sits in a DST gap can carry the skipped hour along.
const dateAt = (base: Date, daysAhead: number, hour: number, minute = 0): Date =>
  new Date(base.getFullYear(), base.getMonth(), base.getDate() + daysAhead, hour, minute)

const daysToMonday = (now: Date): number => (8 - now.getDay()) % 7 || 7

/** Soonest first. `until` takes the time of the pick, so an hour counts from there. */
export function snoozeChoices(
  opened: Date,
  t: Translate
): { label: string; until: (now: Date) => number }[] {
  const after = (count: number) => ({
    label: t('threads.snooze.forHours', '{{count}} hours', {
      count,
      defaultValue_one: '{{count}} hour'
    }),
    until: (now: Date) => now.getTime() + count * HOUR_MS
  })
  return [
    {
      label: t('threads.snooze.quarterHour', '15 minutes'),
      until: (now) => now.getTime() + 15 * MINUTE_MS
    },
    after(1),
    after(3),
    {
      label: t('threads.snooze.tomorrow', 'Tomorrow'),
      until: (now) => dateAt(now, 1, MORNING_HOUR).getTime()
    },
    // On a Sunday, Monday is tomorrow.
    ...(daysToMonday(opened) > 1
      ? [
          {
            label: t('threads.snooze.nextWeek', 'Next week'),
            until: (now: Date) => dateAt(now, daysToMonday(now), MORNING_HOUR).getTime()
          }
        ]
      : [])
  ]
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

export const localTime = (date: Date): string =>
  `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`

export const nextFullHour = (now: Date): Date => dateAt(now, 0, now.getHours() + 1)

/** The picked day at `time` ("09:00"); null unless that is a time ahead. */
export function customSnoozeUntil(day: Date, time: string, now: number): number | null {
  const [, hour, minute] = /^(\d{2}):(\d{2})$/.exec(time) ?? []
  if (!hour || !minute) {
    return null
  }
  const wake = dateAt(day, 0, Number(hour), Number(minute))
  // Date picks the first occurrence of a repeated time. The second may still be ahead.
  if (wake.getTime() <= now) {
    const repeated = dateAt(day, 1, 0).getTimezoneOffset() - wake.getTimezoneOffset()
    if (repeated > 0) {
      wake.setTime(wake.getTime() + repeated * MINUTE_MS)
    }
  }
  // A time skipped by a DST change does not exist.
  return wake.getTime() > now &&
    wake.toDateString() === day.toDateString() &&
    localTime(wake) === time
    ? wake.getTime()
    : null
}

/** "6:00 PM" today, else "Tue, Dec 29, 9:00 AM". */
export function customSnoozeLabel(until: number, now: number): string {
  const today = new Date(until).toDateString() === new Date(now).toDateString()
  return uiDateTimeFormat(today ? TIME : DATE_TIME).format(until)
}
