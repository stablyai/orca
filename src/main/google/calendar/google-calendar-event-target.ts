// The event a calendar change acts on: one occurrence of a repeating event by default, its whole
// series with --series, and its length so a moved start keeps it.
import { GoogleToolError, type GoogleApi } from '../google-api-client'
import {
  findCalendarEvent,
  findLiveCalendarEvent,
  type CalendarEntry,
  type CalendarEvent
} from './google-calendar-read'
import { DEFAULT_EVENT_MINUTES } from './google-event-time'

/** The event a change acts on: the occurrence named, or its whole series with --series (and then
 *  the occurrence that named it, if one did). */
export async function targetEvent(
  api: GoogleApi,
  args: { ref: string; calendar?: string; series?: boolean }
): Promise<{ calendar: CalendarEntry; event: CalendarEvent; occurrence?: CalendarEvent }> {
  const { calendar, event } = await findLiveCalendarEvent(api, args)
  if (args.series) {
    if (event.recurringEventId) {
      const series = await findCalendarEvent(api, calendar, event.recurringEventId)
      if (!series) {
        throw new GoogleToolError('That repeating event is gone.')
      }
      return { calendar, event: series, occurrence: event }
    }
    if (!event.recurrence) {
      throw new GoogleToolError("That event doesn't repeat; drop --series.")
    }
    return { calendar, event }
  }
  if (event.recurrence) {
    throw new GoogleToolError(
      'That is a whole repeating event. Add --series to change every occurrence, or use one occurrence’s ref from `orca calendar list`.'
    )
  }
  return { calendar, event }
}

export function eventLength(event: CalendarEvent): { minutes: number | null; days: number } {
  if (event.start.date && event.end.date) {
    const days = (Date.parse(event.end.date) - Date.parse(event.start.date)) / 86_400_000
    return { minutes: null, days: Math.max(1, days) }
  }
  const ms = Date.parse(event.end.dateTime ?? '') - Date.parse(event.start.dateTime ?? '')
  return { minutes: Number.isFinite(ms) ? ms / 60_000 : DEFAULT_EVENT_MINUTES, days: 0 }
}
