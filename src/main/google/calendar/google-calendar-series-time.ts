// `orca calendar update --series` takes times on the occurrence its ref names, but Google stores a
// series' times as its first occurrence's.
import type { CalendarEvent } from './google-calendar-read'
import type { EventTime } from './google-event-time'
import { addDays, addZonedDays, zonedDate, zonedWallMs } from './google-time-zone'

const instant = (event: CalendarEvent) => Date.parse(event.start.dateTime ?? '')

// A rule that names its own days (BYDAY) would contradict a first occurrence moved off them.
const NAMES_DAYS = /[;:]BY(?:DAY|MONTH|YEARDAY|WEEKNO)/i

/** The given times moved to the series' first day, on the same clock. They count from the first day or
 *  the occurrence's, whichever is nearer; under a rule that names days, a start changes only the time. */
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
  const anchor = start ?? end
  if (!anchor) {
    return { start, end }
  }
  const dayOf = (event: CalendarEvent) =>
    Date.parse(event.start.date ?? zonedDate(instant(event), zones.series))
  const first = dayOf(series)
  const named = dayOf(occurrence)
  const given = Date.parse(anchor.kind === 'day' ? anchor.date : zonedDate(anchor.ms, zones.given))
  let from = Math.abs(given - first) <= Math.abs(given - named) ? first : named
  if (start && series.recurrence?.some((rule) => NAMES_DAYS.test(rule))) {
    from = given
  }
  const days = (first - from) / 86_400_000
  const shift = (time: EventTime | null): EventTime | null =>
    time?.kind === 'day'
      ? { kind: 'day', date: addDays(time.date, days) }
      : time && { kind: 'time', ms: addZonedDays(time.ms, days, zones.given) }
  const moved = { start: shift(start), end: shift(end) }
  // A repeated clock moves to its first instant; a series kept at the second one needs the second.
  if (
    !start &&
    end?.kind === 'time' &&
    end.ms > instant(occurrence) &&
    moved.end?.kind === 'time' &&
    moved.end.ms <= instant(series)
  ) {
    const length =
      zonedWallMs(moved.end.ms, zones.given) - zonedWallMs(instant(series), zones.given)
    moved.end.ms = instant(series) + length
  }
  return moved
}
