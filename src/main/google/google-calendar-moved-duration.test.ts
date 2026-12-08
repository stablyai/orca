import { expect, it } from 'vitest'
import { CalendarUpdateParams } from '../../shared/rpc-contract/google-write-params'
import type { GoogleApi } from './google-api-client'
import { updateCalendarEvent } from './google-calendar-write'

it.each([
  ['2026-12-04T10:00:20Z', '2026-12-04T12:00:20.000Z'],
  ['2026-12-04T10:01:30Z', '2026-12-04T12:01:30.000Z']
])(
  'preserves the complete event duration when moving an event ending at %s',
  async (end, movedEnd) => {
    let stored = {
      id: 'meeting',
      summary: 'Planning',
      start: { dateTime: '2026-12-04T10:00:00Z' },
      end: { dateTime: end }
    }
    const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
    const api: GoogleApi = {
      email: 'owner@example.test',
      get: unexpected,
      bytes: unexpected,
      find: async (_service, url, read) =>
        read(url.endsWith('/calendarList/primary') ? { id: 'primary', timeZone: 'UTC' } : stored),
      send: async (_service, write, read) => {
        stored = { ...stored, ...write.json }
        const answer = read(stored)
        if (answer === null) {
          throw new Error('Unreadable event response')
        }
        return answer
      }
    }

    const result = await updateCalendarEvent(api, {
      ...CalendarUpdateParams.parse({ ref: 'meeting', start: '2026-12-04T12:00:00Z' }),
      now: Date.parse('2026-12-03T12:00:00Z')
    })

    expect(result.event.start).toBe('2026-12-04T12:00:00.000Z')
    expect(result.event.end).toBe(movedEnd)
    expect(stored.end.dateTime).toBe(movedEnd)
  }
)
