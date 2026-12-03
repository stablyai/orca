import { expect, it } from 'vitest'
import { CalendarUpdateParams } from '../../shared/rpc-contract/google-write-params'
import type { GoogleApi, GoogleWrite } from './google-api-client'
import { updateCalendarEvent } from './google-calendar-write'

it('refuses conflicting end and duration before changing any event fields', async () => {
  const original = {
    id: 'meeting',
    summary: 'Planning',
    start: { dateTime: '2026-12-04T10:00:00Z' },
    end: { dateTime: '2026-12-04T11:00:00Z' }
  }
  let saved = structuredClone(original)
  const writes: GoogleWrite[] = []
  const reads: string[] = []
  const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
  const api: GoogleApi = {
    email: 'owner@example.test',
    get: unexpected,
    bytes: unexpected,
    find: async (_service, url, read) => {
      reads.push(url)
      return read(
        url.endsWith('/calendarList/primary') ? { id: 'primary', timeZone: 'UTC' } : saved
      )
    },
    send: async (_service, write, read) => {
      writes.push(write)
      saved = { ...saved, ...(write.json as Partial<typeof saved>) }
      const answer = read(saved)
      if (answer === null) {
        throw new Error('Unreadable event response')
      }
      return answer
    }
  }
  const update = (fields: Record<string, string>) =>
    updateCalendarEvent(api, {
      ...CalendarUpdateParams.parse({ ref: 'meeting', ...fields }),
      now: Date.parse('2026-12-03T12:00:00Z')
    })

  for (const start of [undefined, '2026-12-04T09:00:00Z']) {
    await expect(
      update({
        title: 'Changed agenda',
        ...(start ? { start } : {}),
        end: '2026-12-04T10:30:00Z',
        duration: '2h'
      })
    ).rejects.toMatchObject({ name: 'GoogleToolError', message: 'Pick one: --end or --duration.' })
    expect(saved).toEqual(original)
    expect(writes).toEqual([])
    expect(reads).toEqual([])
  }

  for (const [fields, expectedEnd] of [
    [{ end: '2026-12-04T10:30:00Z' }, '2026-12-04T10:30:00.000Z'],
    [{ duration: '2h' }, '2026-12-04T12:00:00.000Z'],
    [{ start: '2026-12-04T12:00:00Z' }, '2026-12-04T13:00:00.000Z']
  ] as const) {
    saved = structuredClone(original)
    await update(fields)
    expect(saved.end.dateTime).toBe(expectedEnd)
    expect(saved.summary).toBe('Planning')
  }
  expect(writes).toHaveLength(3)
  expect(writes.every((write) => write.method === 'PATCH')).toBe(true)
})
