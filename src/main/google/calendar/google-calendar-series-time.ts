// `orca calendar update --series` takes times on the occurrence its ref names, but Google stores a
// series' times as its first occurrence's.
import type { CalendarEvent } from './google-calendar-read'
import type { EventTime } from './google-event-time'
import { addDays, addZonedDays, zonedDate } from './google-time-zone'

// A rule that names its own days (BYDAY) would contradict a first occurrence moved off them.
const NAMES_DAYS = /[;:]BY(?:DAY|MONTH|YEARDAY|WEEKNO)/i

/** The given times moved from the occurrence's day to the series' first one, on the same clock. */
export function timesOnFirstOccurrence({
  series,
  occurrence,
  start,
  end,
  zones
}: {
  series: CalendarEvent
  occurrence: CalendarEvent
  /** Null when only the end is new, so the series keeps its stored start. */
  start: EventTime | null
  end: EventTime | null
  /** The zone the series is stored in, and the one the new times are in. */
  zones: { series: string; given: string }
}): { start: EventTime | null; end: EventTime | null } {
  const dayOf = (event: CalendarEvent) =>
    event.start.date ?? zonedDate(Date.parse(event.start.dateTime ?? ''), zones.series)
  const first = dayOf(series)
  let from = dayOf(occurrence)
  if (start) {
    const given = start.kind === 'day' ? start.date : zonedDate(start.ms, zones.given)
    if (given === first || series.recurrence?.some((rule) => NAMES_DAYS.test(rule))) {
      from = given
    }
  }
  const days = (Date.parse(first) - Date.parse(from)) / 86_400_000
  const shift = (time: EventTime | null): EventTime | null =>
    time?.kind === 'day'
      ? { kind: 'day', date: addDays(time.date, days) }
      : time && { kind: 'time', ms: addZonedDays(time.ms, days, zones.given) }
  return { start: shift(start), end: shift(end) }
}
