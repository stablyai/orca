// `orca calendar update --series` takes times on the occurrence its ref names, but Google stores a
// series' times as its first occurrence's.
import { GoogleToolError } from '../google-api-client'
import type { CalendarEvent } from './google-calendar-read'
import type { EventTime } from './google-event-time'
import { addDays, addZonedDays, zonedDate, zonedWallMs } from './google-time-zone'

const instant = (event: CalendarEvent) => Date.parse(event.start.dateTime ?? '')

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
    event.start.date ?? zonedDate(instant(event), zones.series)
  const named = dayOf(occurrence)
  const first = dayOf(series)
  const days = (Date.parse(first) - Date.parse(named)) / 86_400_000

  if (start) {
    const given = start.kind === 'day' ? start.date : zonedDate(start.ms, zones.given)
    // A repeat rule can name its own days (BYDAY), which a moved first day would contradict.
    if (given !== named) {
      throw new GoogleToolError(
        `That occurrence is on ${named} (${zones.series}), but --start is on ${given} (${zones.given}). --series changes the time of day and keeps the days: give a --start on ${named}, or drop --series to move only this occurrence. To move the series to other days, change its repeat in Google Calendar.`
      )
    }
  } else if (
    end?.kind === 'time' &&
    series.start.dateTime &&
    // Clocks, not instants: either start may be the second 01:30 of a rollback.
    (!occurrence.start.dateTime ||
      zonedWallMs(instant(occurrence), zones.given) + days * 86_400_000 !==
        zonedWallMs(instant(series), zones.given))
  ) {
    throw new GoogleToolError(
      `That occurrence doesn't start at its series' time of day (${zones.given}), so --end alone is unclear. Pass --start too, or --duration instead of --end.`
    )
  }

  const shift = (time: EventTime | null, flag: string): EventTime | null => {
    if (!time) {
      return null
    }
    if (time.kind === 'day') {
      return { kind: 'day', date: addDays(time.date, days) }
    }
    const ms = addZonedDays(time.ms, days, zones.given)
    if (ms === null) {
      throw new GoogleToolError(
        `The series starts on ${first}, when the clocks in ${zones.given} skip that ${flag} time. Pick another time.`
      )
    }
    return { kind: 'time', ms }
  }
  const moved = { start: shift(start, '--start'), end: shift(end, '--end') }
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
