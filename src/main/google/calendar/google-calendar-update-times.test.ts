import { expect, it } from 'vitest'
import { CalendarUpdateParams } from '#shared/rpc-contract/google-write-params'
import type { GoogleApi, GoogleWrite } from '../google-api-client'
import { updateCalendarEvent } from './google-calendar-write'

type Time = { date?: string; dateTime?: string; timeZone?: string }

// A stored event (10:00 to 11:00 unless given), and the writes an update sends for it.
function storedEvent({
  start = { dateTime: '2026-12-04T10:00:00Z' },
  end = { dateTime: '2026-12-04T11:00:00Z' },
  attendees = []
}: { start?: Time; end?: Time; attendees?: { email: string }[] } = {}) {
  const original = { id: 'meeting', summary: 'Planning', start, end, attendees }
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
  const update = (fields: Record<string, string | boolean | string[]>) =>
    updateCalendarEvent(api, {
      ...CalendarUpdateParams.parse({ ref: 'meeting', ...fields }),
      now: Date.parse('2026-12-03T12:00:00Z')
    })
  return { writes, reads, update }
}

it('sets and clears only the event color without rewriting times or guests', async () => {
  const { writes, update } = storedEvent({ attendees: [{ email: 'guest@example.test' }] })
  await update({ colorId: '7' })
  await update({ colorId: 'default' })
  await update({ title: 'New title' })
  expect(writes.map((write) => write.json)).toEqual([
    { colorId: '7' },
    { colorId: null },
    { summary: 'New title' }
  ])
})

it('keeps the stored answer of a guest named in both --with and --without', async () => {
  const guest = {
    email: 'guest@example.test',
    responseStatus: 'accepted',
    optional: true,
    comment: 'x'
  }
  const { writes, update } = storedEvent({ attendees: [guest, { email: 'out@example.test' }] })
  await update({
    title: 'Changed agenda',
    with: ['"Lee, Sam" <GUEST@example.test>', 'new@example.test'],
    without: ['guest@example.test', 'out@example.test']
  })
  expect(writes).toHaveLength(1)
  expect(writes[0]?.json).toEqual({
    summary: 'Changed agenda',
    attendees: [guest, { email: 'new@example.test' }]
  })
})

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
  ['a new length', { duration: '7h' }],
  ["a local end in the start's zone", { end: '2027-01-10T16:00' }]
])('%s keeps both zones of a flight', async (_edit, fields) => {
  const { writes, update } = storedEvent({
    start: { dateTime: '2027-01-10T09:00:00-05:00', timeZone: 'America/New_York' },
    end: { dateTime: '2027-01-10T12:00:00-08:00', timeZone: 'America/Los_Angeles' }
  })

  await update(fields)

  expect(writes[0].json).toMatchObject({
    start: { dateTime: '2027-01-10T14:00:00.000Z', timeZone: 'America/New_York' },
    end: { dateTime: '2027-01-10T21:00:00.000Z', timeZone: 'America/Los_Angeles' }
  })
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
