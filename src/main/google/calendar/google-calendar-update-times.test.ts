import { expect, it } from 'vitest'
import { CalendarUpdateParams } from '#shared/rpc-contract/google-write-params'
import type { GoogleApi, GoogleWrite } from '../google-api-client'
import { updateCalendarEvent } from './google-calendar-write'

type Time = { date?: string; dateTime?: string; timeZone?: string }

// A stored event (10:00 to 11:00 unless given), and the writes an update sends for it.
function storedEvent({
  start = { dateTime: '2026-12-04T10:00:00Z' },
  end = { dateTime: '2026-12-04T11:00:00Z' },
  attendees = [],
  occurrence,
  rule = 'RRULE:FREQ=WEEKLY;BYDAY=TU'
}: {
  start?: Time
  end?: Time
  attendees?: { email: string }[]
  occurrence?: { start: Time; end: Time }
  rule?: string
} = {}) {
  const original = {
    id: 'meeting',
    summary: 'Planning',
    start,
    end,
    attendees,
    ...(occurrence ? { recurrence: [rule] } : {})
  }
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
        url.endsWith('/calendarList/primary')
          ? { id: 'primary', timeZone: 'UTC' }
          : url.endsWith('/meeting_1')
            ? { id: 'meeting_1', recurringEventId: 'meeting', ...occurrence }
            : original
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

const newYork = (start: string, end: string) => ({
  start: { dateTime: start, timeZone: 'America/New_York' },
  end: { dateTime: end, timeZone: 'America/New_York' }
})
// Tuesdays 22:00 to 23:00, first in daylight time and named by an occurrence in standard time.
const tuesdays = {
  ...newYork('2026-10-06T22:00:00-04:00', '2026-10-06T23:00:00-04:00'),
  occurrence: newYork('2027-01-05T22:00:00-05:00', '2027-01-05T23:00:00-05:00')
}

it.each([
  ['start', { start: '2027-01-05T15:00' }, '2026-10-06T19:00:00.000Z', '2026-10-06T20:00:00.000Z'],
  [
    'end past midnight',
    { end: '2027-01-06T01:00' },
    '2026-10-07T02:00:00.000Z',
    '2026-10-07T05:00:00.000Z'
  ],
  [
    'start and end in another offset',
    { start: '2027-01-06T04:00+08:00', end: '2027-01-06T06:00+08:00' },
    '2026-10-06T19:00:00.000Z',
    '2026-10-06T21:00:00.000Z'
  ]
])("a series keeps its first day when an occurrence's ref gives a new %s", async (...row) => {
  const [, fields, start, end] = row
  const { writes, update } = storedEvent(tuesdays)

  await update({ ref: 'meeting_1', series: true, ...fields })

  expect(writes).toHaveLength(1)
  expect(writes[0].url).toContain('/events/meeting?')
  expect(writes[0].json).toMatchObject({ start: { dateTime: start }, end: { dateTime: end } })
})

it('an all-day series keeps its first day when an occurrence gets a new last day', async () => {
  const { writes, update } = storedEvent({
    start: { date: '2026-10-06' },
    end: { date: '2026-10-07' },
    occurrence: { start: { date: '2027-01-05' }, end: { date: '2027-01-06' } }
  })

  await update({ ref: 'meeting_1', series: true, end: '2027-01-06' })

  expect(writes[0].json).toEqual({ start: { date: '2026-10-06' }, end: { date: '2026-10-08' } })
})

it.each([
  ['stays on the days its rule names', 'RRULE:FREQ=WEEKLY;BYDAY=TU', '2026-10-06T19:00:00.000Z'],
  ['moves along when its rule names none', 'RRULE:FREQ=WEEKLY', '2026-10-07T19:00:00.000Z']
])('a series given a start one day later %s', async (_rule, rule, start) => {
  const { writes, update } = storedEvent({ ...tuesdays, rule })

  await update({ ref: 'meeting_1', series: true, start: '2027-01-06T15:00' })

  expect(writes[0].json).toMatchObject({ start: { dateTime: start } })
})

it.each([
  ['start', { start: '2026-10-13T22:00' }, '2026-10-14T02:00:00.000Z', '2026-10-14T03:00:00.000Z'],
  ['end', { end: '2026-10-06T23:30' }, '2026-10-07T02:00:00.000Z', '2026-10-07T03:30:00.000Z']
])("a new %s near the series' first day is not moved back", async (_field, fields, start, end) => {
  const { writes, update } = storedEvent({ ...tuesdays, rule: 'RRULE:FREQ=WEEKLY' })

  await update({ ref: 'meeting_1', series: true, ...fields })

  expect(writes[0].json).toMatchObject({ start: { dateTime: start }, end: { dateTime: end } })
})

it.each([
  ['RRULE:FREQ=WEEKLY;BYDAY=TU', '2026-10-13', '2026-10-13'],
  ['RRULE:FREQ=WEEKLY;BYDAY=TU,TH', '2026-10-08', '2026-10-08'],
  ['RRULE:FREQ=WEEKLY;BYDAY=TU', '2026-10-07', '2026-10-06'],
  ['RRULE:FREQ=MONTHLY;BYDAY=1TU', '2026-10-13', '2026-10-06']
])('a series under %s given a start on %s begins on %s', async (rule, given, first) => {
  const meeting = newYork('2026-10-06T10:00:00-04:00', '2026-10-06T11:00:00-04:00')
  const { writes, update } = storedEvent({ ...meeting, occurrence: meeting, rule })

  await update({ ref: 'meeting_1', series: true, start: `${given}T15:00` })

  expect(writes[0].json).toMatchObject({ start: { dateTime: `${first}T19:00:00.000Z` } })
})

it.each([
  [
    'an occurrence moved to another day',
    { ...tuesdays, occurrence: newYork('2027-01-06T22:00:00-05:00', '2027-01-06T23:00:00-05:00') },
    '2027-01-06T23:30',
    '2026-10-07T02:00:00.000Z',
    '2026-10-07T03:30:00.000Z'
  ],
  [
    'a series that starts at the second 01:30',
    {
      ...newYork('2026-11-01T01:30:00-05:00', '2026-11-01T02:00:00-05:00'),
      occurrence: newYork('2027-01-03T01:30:00-05:00', '2027-01-03T02:00:00-05:00')
    },
    '2027-01-03T01:45',
    '2026-11-01T06:30:00.000Z',
    '2026-11-01T06:45:00.000Z'
  ]
])('a new end alone fits %s', async (_case, stored, given, start, end) => {
  const { writes, update } = storedEvent(stored)

  await update({ ref: 'meeting_1', series: true, end: given })

  expect(writes[0].json).toMatchObject({ start: { dateTime: start }, end: { dateTime: end } })
})

// The clocks skip 02:00 to 03:00 on the first day.
const fromClockChange = {
  ...newYork('2026-03-08T10:00:00-04:00', '2026-03-08T11:00:00-04:00'),
  occurrence: newYork('2026-03-15T10:00:00-04:00', '2026-03-15T11:00:00-04:00')
}

it.each([
  [
    'an end alone on an occurrence with its own clock',
    { ...tuesdays, occurrence: newYork('2027-01-05T14:00:00-05:00', '2027-01-05T15:00:00-05:00') },
    { end: '2027-01-05T16:00' },
    'That occurrence starts at another time than its series; give --start too.'
  ],
  [
    'an end alone in a zone where only one of the two starts moves',
    tuesdays,
    { end: '2027-01-06T13:00', tz: 'Asia/Tokyo' },
    'That occurrence starts at another time than its series; give --start too.'
  ],
  [
    'a start the first day skips',
    fromClockChange,
    { start: '2026-03-15T02:30' },
    '--start takes a real clock time; 02:30 is not one on 2026-03-08.'
  ],
  [
    'an end the first day skips',
    fromClockChange,
    { start: '2026-03-15T01:00', end: '2026-03-15T02:30' },
    '--end takes a real clock time; 02:30 is not one on 2026-03-08.'
  ]
])('a series update refuses %s before writing', async (_case, stored, fields, message) => {
  const { writes, update } = storedEvent(stored)

  await expect(update({ ref: 'meeting_1', series: true, ...fields })).rejects.toMatchObject({
    name: 'GoogleToolError',
    message
  })
  expect(writes).toEqual([])
})
