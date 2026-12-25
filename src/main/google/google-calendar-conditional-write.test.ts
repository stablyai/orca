import { expect, it, vi } from 'vitest'
import { googleApi } from './google-api-client'
import { respondToCalendarEvent } from './google-calendar-write'

vi.mock('./google-credential-store', () => ({
  readGoogleAccount: async (email: string) => ({
    email,
    status: 'connected',
    accessToken: 'fixture',
    expiresAt: 3_600_000
  })
}))

it('preserves another guest’s newer RSVP when answering a single occurrence', async () => {
  const email = 'guest@example.test'
  const id = 'meeting_20261204T100000Z'
  let saved = {
    id,
    recurringEventId: 'meeting',
    etag: '"one"',
    start: { dateTime: '2026-12-04T10:00:00Z' },
    end: { dateTime: '2026-12-04T11:00:00Z' },
    attendees: [
      { email, self: true, responseStatus: 'needsAction' },
      { email: 'another@example.test', responseStatus: 'accepted' }
    ]
  }
  const api = await googleApi(email, {
    now: () => 0,
    http: async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path.includes('/calendarList/')) {
        return Response.json({ id: 'primary' })
      }
      if (!path.endsWith(`/events/${id}`)) {
        return new Response(null, { status: 404 })
      }
      if (init?.method === 'GET') {
        const snapshot = Response.json(saved)
        saved.etag = '"two"'
        saved.attendees[1].responseStatus = 'declined'
        return snapshot
      }
      const version = new Headers(init?.headers).get('if-match')
      if (version && version !== saved.etag) {
        return new Response(null, { status: 412 })
      }
      saved = { ...saved, ...JSON.parse(String(init?.body)) }
      return Response.json(saved)
    }
  })

  const accept = () => respondToCalendarEvent(api, { ref: id, answer: 'accept', now: 0 })
  await expect(accept()).rejects.toMatchObject({ status: 412 })
  expect(saved.attendees.map((guest) => guest.responseStatus)).toEqual(['needsAction', 'declined'])

  await accept()
  expect(saved.attendees.map((guest) => guest.responseStatus)).toEqual(['accepted', 'declined'])
})
