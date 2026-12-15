import { expect, it } from 'vitest'
import { GoogleToolError, type GoogleApi } from './google-api-client'
import { suggestCalendarTime } from './google-calendar-free-time'

const api: GoogleApi = {
  email: 'owner@example.test',
  get: async () => {
    throw new Error('Unexpected Google read')
  },
  find: async (_service, url, read) => {
    if (url.endsWith('/calendarList/primary')) {
      return read({ id: 'primary', timeZone: 'UTC' })
    }
    throw new Error('Unexpected Google lookup')
  },
  send: async (_service, _write, read) => {
    const answer = read({ calendars: { primary: { busy: [] } } })
    if (answer === null) {
      throw new Error('Invalid free/busy answer')
    }
    return answer
  },
  bytes: async () => {
    throw new Error('Unexpected Google download')
  }
}

it('answers impossible minutes in --hours with the usage instead of an internal error', async () => {
  for (const hours of ['09:75-17:00', '09:00-17:60']) {
    await expect(
      suggestCalendarTime(api, { with: [], duration: '30m', hours, now: 0 })
    ).rejects.toThrow(GoogleToolError)
  }
  const view = await suggestCalendarTime(api, {
    with: [],
    duration: '30m',
    hours: '9:00-24:00',
    now: Date.parse('2026-11-03T09:00:00Z')
  })
  expect(view.hours).toEqual({ from: '09:00', to: '24:00' })
})

it('reads named attendees the way calendar create does, once each, without this account', async () => {
  const asked: unknown[] = []
  const view = await suggestCalendarTime(
    {
      ...api,
      send: async (_service, write, read) => {
        asked.push(write.json)
        const answer = read({
          calendars: { primary: { busy: [] }, 'sam@example.test': { busy: [] } }
        })
        if (answer === null) {
          throw new Error('Invalid free/busy answer')
        }
        return answer
      }
    },
    {
      with: ['"Lee, Sam" <Sam@Example.test>', 'sam@example.test', 'Owner <owner@example.test>'],
      duration: '30m',
      now: Date.parse('2026-11-03T09:00:00Z')
    }
  )
  expect(view.people).toEqual(['sam@example.test'])
  expect(asked).toEqual([
    expect.objectContaining({ items: [{ id: 'primary' }, { id: 'sam@example.test' }] })
  ])
})

it('bounds skipped --hours at the clock jump instead of shifting the window', async () => {
  // Friday in Jerusalem jumps from 01:59 to 03:00.
  const suggest = (hours: string) =>
    suggestCalendarTime(
      {
        ...api,
        find: async (_service, _url, read) => read({ id: 'primary', timeZone: 'Asia/Jerusalem' })
      },
      {
        with: [],
        duration: '30m',
        hours,
        from: '2027-03-26',
        to: '2027-03-26',
        now: Date.parse('2027-03-25T12:00:00Z')
      }
    )

  expect((await suggest('02:15-02:45')).slots).toEqual([])
  expect((await suggest('02:30-03:30')).slots).toEqual([
    { start: '2027-03-26T00:00:00.000Z', end: '2027-03-26T00:30:00.000Z' }
  ])
})
