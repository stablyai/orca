import { expect, it } from 'vitest'
import { CalendarUpdateParams } from '../../shared/rpc-contract/google-write-params'
import type { GoogleApi, GoogleWrite } from './google-api-client'
import { updateCalendarEvent } from './google-calendar-write'

type StoredEvent = {
  id: string
  summary: string
  start: { date?: string; dateTime?: string; timeZone?: string }
  end: { date?: string; dateTime?: string; timeZone?: string }
}

function calendarApi(original: StoredEvent) {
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
  const update = (fields: Record<string, string>) =>
    updateCalendarEvent(api, {
      ...CalendarUpdateParams.parse({ ref: original.id, ...fields }),
      now: Date.parse('2026-12-03T12:00:00Z')
    })
  return { writes, update }
}

it('converts a timed event to an all-day event and clears dateTime and timeZone', async () => {
  const { writes, update } = calendarApi({
    id: 'meeting',
    summary: 'Planning',
    start: { dateTime: '2026-12-04T10:00:00Z', timeZone: 'UTC' },
    end: { dateTime: '2026-12-04T11:00:00Z', timeZone: 'UTC' }
  })

  await update({ start: '2026-12-05' })

  expect(writes).toHaveLength(1)
  expect(writes[0].method).toBe('PATCH')
  expect(writes[0].json).toEqual({
    start: { date: '2026-12-05', dateTime: null, timeZone: null },
    end: { date: '2026-12-06', dateTime: null, timeZone: null }
  })
})

it('converts an all-day event to a timed event and clears date in the PATCH payload', async () => {
  const { writes, update } = calendarApi({
    id: 'offsite',
    summary: 'Offsite',
    start: { date: '2026-12-05' },
    end: { date: '2026-12-06' }
  })

  await update({ start: '2026-12-05T10:00:00Z', duration: '1h' })

  expect(writes).toHaveLength(1)
  expect(writes[0].method).toBe('PATCH')
  expect(writes[0].json).toEqual({
    start: { dateTime: '2026-12-05T10:00:00.000Z', timeZone: 'UTC', date: null },
    end: { dateTime: '2026-12-05T11:00:00.000Z', timeZone: 'UTC', date: null }
  })
})
