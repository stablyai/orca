import { expect, it } from 'vitest'
import { CalendarUpdateParams } from '../../shared/rpc-contract/google-write-params'
import type { GoogleApi, GoogleWrite } from './google-api-client'
import { updateCalendarEvent } from './google-calendar-write'

type Time = { date?: string; dateTime?: string; timeZone?: string }

// A stored event (10:00 to 11:00 unless given), and the writes an update sends for it.
function storedEvent({
  start = { dateTime: '2026-12-04T10:00:00Z' },
  end = { dateTime: '2026-12-04T11:00:00Z' }
}: { start?: Time; end?: Time } = {}) {
  const original = { id: 'meeting', summary: 'Planning', start, end }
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
        url.endsWith('/calendarList/primary') ? { id: 'primary', timeZone: 'UTC' } : original
      )
    },
    send: async (_service, write, read) => {
      writes.push(write)
      const answer = read(original)
      if (answer === null) {
        throw new Error('Unreadable event response')
      }
      return answer
    }
  }
  const update = (fields: Record<string, string | boolean>) =>
    updateCalendarEvent(api, {
      ...CalendarUpdateParams.parse({ ref: 'meeting', ...fields }),
      now: Date.parse('2026-12-03T12:00:00Z')
    })
  return { writes, reads, update }
}

it('refuses conflicting end and duration before changing any event fields', async () => {
  const { writes, reads, update } = storedEvent()

  for (const start of [undefined, '2026-12-04T09:00:00Z']) {
    await expect(
      update({
        title: 'Changed agenda',
        ...(start ? { start } : {}),
        end: '2026-12-04T10:30:00Z',
        duration: '2h'
      })
    ).rejects.toMatchObject({ name: 'GoogleToolError', message: 'Pick one: --end or --duration.' })
    expect(writes).toEqual([])
    expect(reads).toEqual([])
  }

  for (const [fields, expectedEnd] of [
    [{ end: '2026-12-04T10:30:00Z' }, '2026-12-04T10:30:00.000Z'],
    [{ duration: '2h' }, '2026-12-04T12:00:00.000Z'],
    [{ start: '2026-12-04T12:00:00Z' }, '2026-12-04T13:00:00.000Z']
  ] as const) {
    writes.length = 0
    await update(fields)
    expect(writes).toHaveLength(1)
    expect(writes[0].method).toBe('PATCH')
    expect(writes[0].json).toMatchObject({ end: { dateTime: expectedEnd } })
    expect(writes[0].json).not.toHaveProperty('summary')
  }
})

it.each([
  ['2026-12-04T10:00:20Z', '2026-12-04T12:00:20.000Z'],
  ['2026-12-04T10:01:30Z', '2026-12-04T12:01:30.000Z']
])('a moved event ending %s keeps its exact length', async (end, movedEnd) => {
  const { writes, update } = storedEvent({ end: { dateTime: end } })

  await update({ start: '2026-12-04T12:00:00Z' })

  expect(writes).toHaveLength(1)
  expect(writes[0].json).toMatchObject({
    start: { dateTime: '2026-12-04T12:00:00.000Z' },
    end: { dateTime: movedEnd }
  })
})

it('makes a timed event all-day only with --all-day, and clears its time', async () => {
  const { writes, update } = storedEvent()

  await expect(update({ start: '2026-12-05' })).rejects.toMatchObject({
    name: 'GoogleToolError',
    message: '--start is a day: add --all-day, or give a time (2026-11-05T10:00).'
  })
  await expect(update({ allDay: true, title: 'Offsite' })).rejects.toMatchObject({
    message: '--all-day takes days: --start 2026-11-05 [--end 2026-11-06].'
  })
  await expect(update({ start: '2026-12-05T10:00:00Z', allDay: true })).rejects.toMatchObject({
    message: '--all-day takes days: --start 2026-11-05 [--end 2026-11-06].'
  })
  await expect(update({ start: '2026-12-05', allDay: true, duration: '2h' })).rejects.toMatchObject(
    { message: 'An all-day event takes --end <day>, not --duration.' }
  )
  expect(writes).toEqual([])

  await update({ start: '2026-12-05', allDay: true })
  await update({ start: '2026-12-05', end: '2026-12-07', allDay: true })
  expect(writes.map((write) => write.json)).toEqual(
    [
      ['2026-12-05', '2026-12-06'],
      ['2026-12-05', '2026-12-08']
    ].map(([first, after]) => ({
      start: { date: first, dateTime: null, timeZone: null },
      end: { date: after, dateTime: null, timeZone: null }
    }))
  )
})

it('makes an all-day event timed from a time --start, and clears its day', async () => {
  const { writes, update } = storedEvent({
    start: { date: '2026-12-05' },
    end: { date: '2026-12-08' }
  })

  await update({ start: '2026-12-05T10:00:00Z' })
  await update({ start: '2026-12-10' })

  expect(writes.map((write) => write.json)).toEqual([
    {
      start: { dateTime: '2026-12-05T10:00:00.000Z', timeZone: 'UTC', date: null },
      end: { dateTime: '2026-12-05T10:30:00.000Z', timeZone: 'UTC', date: null }
    },
    { start: { date: '2026-12-10' }, end: { date: '2026-12-13' } }
  ])
})
