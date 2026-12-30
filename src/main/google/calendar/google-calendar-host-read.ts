import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { parseGoogleJson, type GoogleApi } from '../google-api-client'
import { CALENDAR, EventSchema, pickCalendar, type CalendarEvent } from './google-calendar-read'

const EventListSchema = lazyZodSchema(() =>
  z.object({
    items: z.array(EventSchema).default([]),
    nextPageToken: z.string().optional()
  })
)

export async function listCalendarEventsWindow(
  api: GoogleApi,
  args: {
    calendarId: string
    timeMin: string
    timeMax: string
    query?: string
    pageToken?: string
    maxResults: number
  }
): Promise<{ events: CalendarEvent[]; nextPageToken?: string }> {
  const calendar = await pickCalendar(api, args.calendarId)
  if (calendar.id !== args.calendarId) {
    throw new Error('Google calendar is not available')
  }
  const url = new URL(`${CALENDAR}/calendars/${encodeURIComponent(calendar.id)}/events`)
  url.searchParams.set('timeMin', args.timeMin)
  url.searchParams.set('timeMax', args.timeMax)
  url.searchParams.set('singleEvents', 'true')
  url.searchParams.set('orderBy', 'startTime')
  url.searchParams.set('maxResults', String(args.maxResults))
  if (args.query) {
    url.searchParams.set('q', args.query)
  }
  if (args.pageToken) {
    url.searchParams.set('pageToken', args.pageToken)
  }
  const answer = await api.get('calendar', url.toString(), parseGoogleJson(EventListSchema))
  return {
    events: answer.items.slice(0, args.maxResults),
    ...(answer.nextPageToken ? { nextPageToken: answer.nextPageToken } : {})
  }
}
