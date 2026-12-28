import { expect, it } from 'vitest'
import { CalendarUpdateParams } from '#shared/rpc-contract/google-write-params'
import type { GoogleApi, GoogleWrite } from './google-api-client'
import { updateCalendarEvent } from './google-calendar-write'

// A stored event with two guests, and the writes an update sends for it.
function storedEvent() {
  const original = {
    id: 'meeting',
    summary: 'Planning',
    start: { dateTime: '2026-12-04T10:00:00Z' },
    end: { dateTime: '2026-12-04T11:00:00Z' },
    attendees: [
      {
        email: 'guest@example.test',
        responseStatus: 'accepted',
        optional: true,
        comment: 'plus one'
      },
      { email: 'old@example.test', responseStatus: 'declined' }
    ]
  }
  const writes: GoogleWrite[] = []
  const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
  const api: GoogleApi = {
    email: 'owner@example.test',
    get: unexpected,
    bytes: unexpected,
    find: async (_service, url, read) =>
      read(url.endsWith('/calendarList/primary') ? { id: 'primary', timeZone: 'UTC' } : original),
    send: async (_service, write, read) => {
      writes.push(write)
      const answer = read(original)
      if (answer === null) {
        throw new Error('Unreadable event response')
      }
      return answer
    }
  }
  const update = (fields: Record<string, unknown>) =>
    updateCalendarEvent(api, {
      ...CalendarUpdateParams.parse({ ref: 'meeting', ...fields }),
      now: Date.parse('2026-12-03T12:00:00Z')
    })
  return { writes, update }
}

it('rejects one guest both added and removed before sending any edit', async () => {
  const { writes, update } = storedEvent()

  await expect(
    update({
      title: 'Changed agenda',
      with: ['"Lee, Sam" <GUEST@example.test>'],
      without: ['guest@example.test']
    })
  ).rejects.toMatchObject({
    name: 'GoogleToolError',
    message: 'Pick one: guest@example.test is in both --with and --without.'
  })
  expect(writes).toEqual([])
})

it('adds and removes different guests together, keeping stored details', async () => {
  const { writes, update } = storedEvent()

  await update({
    with: ['New Person <new@example.test>'],
    without: ['old@example.test']
  })
  expect(writes).toHaveLength(1)
  expect(writes[0].method).toBe('PATCH')
  expect(writes[0].json).toEqual({
    attendees: [
      {
        email: 'guest@example.test',
        responseStatus: 'accepted',
        optional: true,
        comment: 'plus one'
      },
      { email: 'new@example.test' }
    ]
  })
})
