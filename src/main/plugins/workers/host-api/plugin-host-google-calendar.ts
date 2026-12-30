import { z } from 'zod'
import { listCalendars } from '../../../google/calendar/google-calendar-read'
import { listCalendarEventsWindow } from '../../../google/calendar/google-calendar-host-read'
import {
  createCalendarEvent,
  deleteCalendarEvent,
  respondToCalendarEvent,
  updateCalendarEvent
} from '../../../google/calendar/google-calendar-write'
import { parseGoogleJson, type GoogleApi } from '../../../google/google-api-client'
import type { PluginCapability } from '#shared/plugins/capabilities/plugin-capabilities'
import type { PluginHostMethodContext } from './plugin-host-method-bind'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type {
  PluginGoogleCalendarConfirmation,
  PluginGoogleHostService
} from './plugin-host-google-binding'
import { PluginHostCallError } from './plugin-host-call-scope'

export type GoogleAdapters = {
  client(grant: PluginCapability, raw: unknown): Promise<GoogleApi>
  account(grant: PluginCapability, raw: unknown): Promise<{ email: string; api: GoogleApi }>
  confirm(ctx: PluginHostMethodContext, subject: PluginGoogleCalendarConfirmation): Promise<boolean>
  now(): number
  googleFailure(error: unknown): never
}

type CalendarMethod = (
  ctx: PluginHostMethodContext,
  grant: PluginCapability,
  params: unknown
) => Promise<unknown>

const text = (value: string | undefined, max: number) => sliceAtCodeUnitLimit(value ?? '', max)
const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null
    ? (() => {
        // SAFETY: guarded as a non-null object; callers read only known optional keys.
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: guarded object read by key.
        return value as Record<string, unknown>
      })()
    : {}
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(String).slice(0, 100) : []

function calendarScope(grant: PluginCapability, calendarId: string): void {
  if (grant.scope?.calendarIds?.length && !grant.scope.calendarIds.includes(calendarId)) {
    throw new PluginHostCallError('not_permitted', 'Google calendar is outside the approved scope')
  }
}

export function projectGoogleEvent(entry: unknown): {
  id: string
  etag?: string
  summary?: string
  start: string
  end: string
  attendees: {
    email: string
    displayName?: string
    responseStatus: 'accepted' | 'declined' | 'tentative' | 'needsAction'
    organizer?: boolean
    self?: boolean
  }[]
  status?: string
  recurrence?: string[]
} {
  const value = record(entry)
  const start = record(value.start)
  const end = record(value.end)
  const attendees = Array.isArray(value.attendees) ? value.attendees : []
  return {
    id: text(String(value.id ?? value.ref ?? ''), 2_048),
    ...(typeof value.etag === 'string' ? { etag: text(value.etag, 512) } : {}),
    ...(typeof value.summary === 'string' ? { summary: text(value.summary, 1_024) } : {}),
    start: text(String(start.dateTime ?? start.date ?? value.start ?? ''), 128),
    end: text(String(end.dateTime ?? end.date ?? value.end ?? ''), 128),
    attendees: attendees.slice(0, 200).map((item) => {
      const attendee = record(item)
      const response = attendee.responseStatus
      return {
        email: text(String(attendee.email ?? ''), 1_024),
        ...(typeof attendee.displayName === 'string'
          ? { displayName: text(attendee.displayName, 512) }
          : {}),
        responseStatus:
          response === 'accepted' || response === 'declined' || response === 'tentative'
            ? response
            : ('needsAction' as const),
        ...(attendee.organizer === true ? { organizer: true } : {}),
        ...(attendee.self === true ? { self: true } : {})
      }
    }),
    ...(typeof value.status === 'string' ? { status: text(value.status, 64) } : {}),
    ...(Array.isArray(value.recurrence)
      ? { recurrence: value.recurrence.slice(0, 20).map((item) => text(String(item), 4_096)) }
      : {})
  }
}

export function createGoogleCalendarAdapters(
  adapters: GoogleAdapters
): Pick<
  PluginGoogleHostService,
  | 'calendarList'
  | 'calendarListEvents'
  | 'calendarGetEvent'
  | 'calendarFreeBusy'
  | 'calendarCreateEvent'
  | 'calendarUpdateEvent'
  | 'calendarDeleteEvent'
  | 'calendarRespondEvent'
> {
  const calendars = async (grant: PluginCapability, raw: unknown) => {
    const p = record(raw)
    const id = String(p.calendarId ?? '')
    calendarScope(grant, id)
    const { email, api } = await adapters.account(grant, p)
    const all = await listCalendars(api, adapters.now()).catch(adapters.googleFailure)
    const found = all.calendars.find((entry) => entry.id === id)
    if (!found) {
      throw new PluginHostCallError('action_failed', 'Google calendar is not available')
    }
    return { api, accountEmail: email, calendarId: found.id, calendarName: found.name }
  }
  const event = async (grant: PluginCapability, raw: unknown) => {
    const p = record(raw)
    const target = await calendars(grant, p)
    const current = await target.api
      .get(
        'calendar',
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(target.calendarId)}/events/${encodeURIComponent(String(p.eventId ?? ''))}`,
        parseGoogleJson(z.object({}).passthrough())
      )
      .catch(adapters.googleFailure)
    return { ...target, shown: projectGoogleEvent(current) }
  }
  const service: {
    calendarList: CalendarMethod
    calendarListEvents: CalendarMethod
    calendarGetEvent: CalendarMethod
    calendarFreeBusy: CalendarMethod
    calendarCreateEvent: CalendarMethod
    calendarUpdateEvent: CalendarMethod
    calendarDeleteEvent: CalendarMethod
    calendarRespondEvent: CalendarMethod
    confirm?: PluginGoogleHostService['confirm']
  } = {
    async calendarList(_ctx, grant, raw) {
      const api = await adapters.client(grant, raw)
      const result = await listCalendars(api, adapters.now()).catch(adapters.googleFailure)
      return {
        calendars: result.calendars
          .filter(
            (entry) =>
              !grant.scope?.calendarIds?.length || grant.scope.calendarIds.includes(entry.id)
          )
          .slice(0, 200)
          .map((entry) => ({
            id: text(entry.id, 1_024),
            name: text(entry.name, 1_024),
            timeZone: text(result.timeZone, 128),
            primary: entry.primary,
            accessRole: text(entry.access, 128)
          }))
      }
    },
    async calendarListEvents(_ctx, grant, raw) {
      const p = record(raw)
      const target = await calendars(grant, p)
      const result = await listCalendarEventsWindow(target.api, {
        calendarId: target.calendarId,
        timeMin: String(p.timeMin ?? ''),
        timeMax: String(p.timeMax ?? ''),
        ...(typeof p.query === 'string' ? { query: p.query } : {}),
        ...(typeof p.pageToken === 'string' ? { pageToken: p.pageToken } : {}),
        maxResults: 20
      }).catch(adapters.googleFailure)
      return {
        events: result.events.slice(0, 20).map((entry) => ({
          id: text(entry.id, 2_048),
          ...(entry.etag ? { etag: text(entry.etag, 512) } : {}),
          ...(entry.summary ? { summary: text(entry.summary, 1_024) } : {}),
          start: text(entry.start.dateTime ?? entry.start.date, 128),
          end: text(entry.end.dateTime ?? entry.end.date, 128),
          attendees: entry.attendees.slice(0, 200).map((attendee) => ({
            email: text(attendee.email, 1_024),
            ...(attendee.displayName ? { displayName: text(attendee.displayName, 512) } : {}),
            responseStatus: attendee.responseStatus,
            ...(attendee.organizer ? { organizer: true } : {}),
            ...(attendee.self ? { self: true } : {})
          })),
          ...(entry.status ? { status: text(entry.status, 64) } : {}),
          ...(entry.recurrence
            ? { recurrence: entry.recurrence.slice(0, 20).map((rule) => text(rule, 4_096)) }
            : {})
        })),
        ...(result.nextPageToken ? { nextPageToken: result.nextPageToken } : {})
      }
    },
    async calendarGetEvent(_ctx, grant, raw) {
      const p = record(raw)
      const target = await calendars(grant, p)
      const result = await target.api
        .get(
          'calendar',
          `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(target.calendarId)}/events/${encodeURIComponent(String(p.eventId ?? ''))}`,
          parseGoogleJson(z.object({}).passthrough())
        )
        .catch(adapters.googleFailure)
      const value = record(result)
      const organizer = record(value.organizer)
      return {
        event: projectGoogleEvent(value),
        ...(typeof value.description === 'string'
          ? { description: text(value.description, 16_384) }
          : {}),
        ...(typeof organizer.displayName === 'string'
          ? { organizer: text(organizer.displayName, 1_024) }
          : typeof organizer.email === 'string'
            ? { organizer: text(organizer.email, 1_024) }
            : {})
      }
    },
    async calendarFreeBusy(_ctx, grant, raw) {
      const p = record(raw)
      const api = await adapters.client(grant, p)
      const ids = strings(p.calendarIds)
      for (const id of ids) {
        calendarScope(grant, id)
      }
      const result = await api
        .send(
          'calendar',
          {
            method: 'POST',
            url: 'https://www.googleapis.com/calendar/v3/freeBusy',
            lookup: true,
            json: {
              timeMin: String(p.timeMin ?? ''),
              timeMax: String(p.timeMax ?? ''),
              items: ids.map((id) => ({ id }))
            }
          },
          parseGoogleJson(
            z.object({
              calendars: z.record(
                z.string(),
                z.object({
                  busy: z.array(z.object({ start: z.string(), end: z.string() })).default([])
                })
              )
            })
          )
        )
        .catch(adapters.googleFailure)
      return {
        calendars: ids.map((calendarId) => ({
          calendarId,
          busy: (result.calendars[calendarId]?.busy ?? []).slice(0, 200)
        }))
      }
    },
    async calendarCreateEvent(ctx, grant, raw) {
      const p = record(raw)
      const target = await calendars(grant, p)
      if (
        !(await adapters.confirm(ctx, {
          kind: 'google.calendar',
          action: 'create',
          accountEmail: target.accountEmail,
          calendarId: target.calendarId,
          calendarName: target.calendarName,
          eventSummary: text(String(p.summary ?? ''), 1_024),
          start: String(p.start ?? ''),
          end: String(p.end ?? ''),
          change: 'Create event'
        }))
      ) {
        return { ok: false as const, reason: 'not_confirmed' as const }
      }
      const result = await createCalendarEvent(target.api, {
        calendar: target.calendarId,
        title: String(p.summary ?? ''),
        start: String(p.start ?? ''),
        ...(typeof p.end === 'string' ? { end: p.end } : {}),
        ...(typeof p.allDay === 'boolean' ? { allDay: p.allDay } : {}),
        ...(typeof p.description === 'string' ? { body: p.description } : {}),
        ...(typeof p.location === 'string' ? { where: p.location } : {}),
        with: strings(p.attendees),
        notify: p.notify !== false,
        ...(Array.isArray(p.recurrence) && p.recurrence[0]
          ? { repeat: String(p.recurrence[0]) }
          : {}),
        now: adapters.now()
      }).catch(adapters.googleFailure)
      return { ok: true as const, event: projectGoogleEvent(result.event) }
    },
    async calendarUpdateEvent(ctx, grant, raw) {
      const p = record(raw)
      const target = await event(grant, p)
      if (
        !(await adapters.confirm(ctx, {
          kind: 'google.calendar',
          action: 'update',
          accountEmail: target.accountEmail,
          calendarId: target.calendarId,
          calendarName: target.calendarName,
          eventSummary: target.shown.summary,
          start: target.shown.start,
          end: target.shown.end,
          change: 'Update event details'
        }))
      ) {
        return { ok: false as const, reason: 'not_confirmed' as const }
      }
      const result = await updateCalendarEvent(target.api, {
        calendar: target.calendarId,
        ref: String(p.eventId ?? ''),
        ...(typeof p.summary === 'string' ? { title: p.summary } : {}),
        ...(typeof p.start === 'string' ? { start: p.start } : {}),
        ...(typeof p.end === 'string' ? { end: p.end } : {}),
        ...(typeof p.allDay === 'boolean' ? { allDay: p.allDay } : {}),
        ...(typeof p.description === 'string' ? { body: p.description } : {}),
        ...(typeof p.location === 'string' ? { where: p.location } : {}),
        with: Array.isArray(p.attendees) ? strings(p.attendees) : [],
        without: [],
        notify: p.notify !== false,
        ...(target.shown.etag ? { condition: { etag: target.shown.etag } } : {}),
        now: adapters.now()
      }).catch(adapters.googleFailure)
      return { ok: true as const, event: projectGoogleEvent(result.event) }
    },
    async calendarDeleteEvent(ctx, grant, raw) {
      const p = record(raw)
      const target = await event(grant, p)
      if (
        !(await adapters.confirm(ctx, {
          kind: 'google.calendar',
          action: 'delete',
          accountEmail: target.accountEmail,
          calendarId: target.calendarId,
          calendarName: target.calendarName,
          eventSummary: target.shown.summary,
          start: target.shown.start,
          end: target.shown.end,
          change: 'Delete event'
        }))
      ) {
        return { ok: false as const, reason: 'not_confirmed' as const }
      }
      const result = await deleteCalendarEvent(target.api, {
        calendar: target.calendarId,
        ref: String(p.eventId ?? ''),
        notify: p.notify !== false,
        ...(target.shown.etag ? { condition: { etag: target.shown.etag } } : {}),
        now: adapters.now()
      }).catch(adapters.googleFailure)
      return { ok: true as const, event: projectGoogleEvent(result.event) }
    },
    async calendarRespondEvent(ctx, grant, raw) {
      const p = record(raw)
      const target = await event(grant, p)
      const response: 'accepted' | 'declined' | 'tentative' =
        p.response === 'declined' || p.response === 'tentative' ? p.response : 'accepted'
      if (
        !(await adapters.confirm(ctx, {
          kind: 'google.calendar',
          action: 'respond',
          accountEmail: target.accountEmail,
          calendarId: target.calendarId,
          calendarName: target.calendarName,
          eventSummary: target.shown.summary,
          start: target.shown.start,
          end: target.shown.end,
          response,
          change: `RSVP ${response}`
        }))
      ) {
        return { ok: false as const, reason: 'not_confirmed' as const }
      }
      const result = await respondToCalendarEvent(target.api, {
        calendar: target.calendarId,
        ref: String(p.eventId ?? ''),
        answer: response === 'accepted' ? 'accept' : response === 'declined' ? 'decline' : 'maybe',
        ...(target.shown.etag ? { condition: { etag: target.shown.etag } } : {}),
        now: adapters.now()
      }).catch(adapters.googleFailure)
      return { ok: true as const, event: projectGoogleEvent(result.event) }
    }
  }
  // SAFETY: the object declares every calendar method below and only adds an unused confirm slot.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every calendar method is declared here.
  return service as Pick<
    PluginGoogleHostService,
    | 'calendarList'
    | 'calendarListEvents'
    | 'calendarGetEvent'
    | 'calendarFreeBusy'
    | 'calendarCreateEvent'
    | 'calendarUpdateEvent'
    | 'calendarDeleteEvent'
    | 'calendarRespondEvent'
  >
}
