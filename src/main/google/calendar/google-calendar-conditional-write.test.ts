import { mkdtempSync, rmSync } from 'node:fs'
import type * as os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { GoogleApi } from '../google-api-client'

const testHome = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (actual) => ({
  ...(await actual<typeof os>()),
  homedir: () => testHome.dir
}))

const { saveGoogleAccount } = await import('../google-credential-store')
const { googleApi } = await import('../google-api-client')
const { createCalendarEvent, deleteCalendarEvent, respondToCalendarEvent, updateCalendarEvent } =
  await import('./google-calendar-write')

const NOW = Date.parse('2026-12-03T12:00:00Z')
const EMAIL = 'owner@example.test'
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
const event = () => ({
  id: 'meeting',
  etag: '"version-1"',
  summary: 'Planning',
  start: { dateTime: '2026-12-04T10:00:00Z' },
  end: { dateTime: '2026-12-04T11:00:00Z' },
  attendees: [
    { email: EMAIL, self: true, responseStatus: 'needsAction' },
    { email: 'guest@example.test', responseStatus: 'accepted' }
  ]
})

beforeEach(async () => {
  testHome.dir = mkdtempSync(join(tmpdir(), 'calendar-conditional-write-'))
  await saveGoogleAccount({
    email: EMAIL,
    client: { clientId: 'test-id', clientSecret: 'test-secret' },
    refreshToken: 'test-refresh',
    accessToken: 'test-access',
    expiresAt: NOW + 3_600_000,
    grantedScopes: [],
    status: 'connected',
    services: [],
    connectedAt: NOW
  })
})

afterEach(() => rmSync(testHome.dir, { recursive: true, force: true }))

const changes: [string, (api: GoogleApi) => Promise<unknown>][] = [
  [
    'updating guests',
    (api) =>
      updateCalendarEvent(api, {
        ref: 'meeting',
        with: ['new@example.test'],
        without: [],
        notify: false,
        now: NOW
      })
  ],
  [
    'responding',
    (api) => respondToCalendarEvent(api, { ref: 'meeting', answer: 'accept', now: NOW })
  ],
  ['deleting', (api) => deleteCalendarEvent(api, { ref: 'meeting', notify: false, now: NOW })]
]

it('refuses to write a different event version than the person confirmed', async () => {
  let writes = 0
  const api: GoogleApi = {
    email: EMAIL,
    get: async (_service, _url, read) => {
      const value = read(event())
      if (value === null) {
        throw new Error('unreadable fake response')
      }
      return value
    },
    find: async (_service, _url, read) => {
      const value = read({ id: EMAIL, timeZone: 'UTC' })
      if (value === null) {
        throw new Error('unreadable fake response')
      }
      return value
    },
    send: async () => {
      writes += 1
      throw new Error('unexpected write')
    },
    bytes: async () => new Uint8Array()
  }

  await expect(
    updateCalendarEvent(api, {
      ref: 'meeting',
      title: 'Changed',
      with: [],
      without: [],
      notify: false,
      condition: { etag: '"stale-version"' },
      now: NOW
    })
  ).rejects.toMatchObject({ status: 412 })
  expect(writes).toBe(0)
})

it.each(changes)('preserves a concurrent event change when %s', async (_name, change) => {
  let saved: ReturnType<typeof event> | null = event()
  const api = await googleApi(EMAIL, {
    now: () => NOW,
    http: async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path.includes('/calendarList/')) {
        return json(200, { id: EMAIL, timeZone: 'UTC' })
      }
      if (init?.method === 'GET') {
        const snapshot = json(200, saved)
        // Another guest responds after the read. PATCH replaces the whole attendees array.
        saved = {
          ...event(),
          etag: '"version-2"',
          summary: 'Organizer changed the agenda',
          attendees: [
            { email: EMAIL, self: true, responseStatus: 'needsAction' },
            { email: 'guest@example.test', responseStatus: 'declined' }
          ]
        }
        return snapshot
      }
      const condition = new Headers(init?.headers).get('if-match')
      // Calendar's documented conditional modification contract, at the HTTP boundary.
      if (condition !== null && condition !== saved?.etag) {
        return json(412, { error: { code: 412, message: 'Precondition Failed' } })
      }
      if (init?.method === 'DELETE') {
        saved = null
        return new Response(null, { status: 204 })
      }
      saved = { ...saved!, ...JSON.parse(String(init?.body)) }
      return json(200, saved)
    }
  })

  await expect(change(api)).rejects.toMatchObject({ name: 'GoogleToolError', status: 412 })
  expect(saved).toMatchObject({
    etag: '"version-2"',
    summary: 'Organizer changed the agenda',
    attendees: [
      { email: EMAIL, self: true, responseStatus: 'needsAction' },
      { email: 'guest@example.test', responseStatus: 'declined' }
    ]
  })
})

it('keeps the same event condition through token renewal and leaves inserts unconditional', async () => {
  let refused = false
  let saved = event()
  const conditions: (string | null)[] = []
  const api = await googleApi(EMAIL, {
    now: () => NOW,
    http: async (input, init) => {
      const url = new URL(String(input))
      if (url.hostname === 'oauth2.googleapis.com') {
        return json(200, { access_token: 'renewed-access', expires_in: 3600, token_type: 'Bearer' })
      }
      if (url.pathname.includes('/calendarList/')) {
        return json(200, { id: EMAIL, timeZone: 'UTC' })
      }
      if (init?.method === 'GET') {
        return json(200, saved)
      }
      const condition = new Headers(init?.headers).get('if-match')
      conditions.push(condition)
      if (init?.method === 'POST') {
        return condition === null ? json(200, event()) : json(400, {})
      }
      if (!refused) {
        refused = true
        return json(401, { error: { code: 401, message: 'Invalid Credentials' } })
      }
      saved = { ...saved, ...JSON.parse(String(init?.body)) }
      return json(200, saved)
    }
  })

  const result = await respondToCalendarEvent(api, { ref: 'meeting', answer: 'accept', now: NOW })
  expect(result.event.attendees).toEqual([
    { email: EMAIL, self: true, response: 'accepted' },
    { email: 'guest@example.test', response: 'accepted' }
  ])
  await createCalendarEvent(api, {
    title: 'New meeting',
    start: '2026-12-04T10:00Z',
    with: [],
    notify: false,
    now: NOW
  })
  expect(conditions).toEqual(['"version-1"', '"version-1"', null])
})
