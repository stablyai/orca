import { expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { suggestCalendarTime } from './google-calendar-free-time'
import { listCalendarEvents } from './google-calendar-read'

const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
const api: GoogleApi = {
  email: 'owner@example.test',
  get: async (_service, _url, read) => {
    const answer = read({ items: [] })
    if (answer === null) {
      throw new Error('Unreadable event response')
    }
    return answer
  },
  bytes: unexpected,
  find: async (_service, _url, read) => read({ id: 'primary', timeZone: 'America/New_York' }),
  send: async (_service, _write, read) => {
    const answer = read({ calendars: { primary: { busy: [] } } })
    if (answer === null) {
      throw new Error('Unreadable free/busy response')
    }
    return answer
  }
}

it('keeps future starts inside default windows without shortening historical reads', async () => {
  for (const { now = '2026-12-03T15:00:00Z', from, to, end, listEnd, first } of [
    {
      from: '2026-12-14',
      end: '2026-12-21T05:00:00.000Z',
      listEnd: '2026-12-16T00:00:00-05:00',
      first: '2026-12-14T14:00:00.000Z'
    },
    {
      now: '2026-10-01T15:00:00Z',
      from: '2026-10-31',
      end: '2026-11-07T05:00:00.000Z',
      listEnd: '2026-11-02T00:00:00-05:00',
      first: '2026-11-02T14:00:00.000Z'
    },
    {
      from: '2026-12-14T02:00:00+09:00',
      end: '2026-12-20T05:00:00.000Z',
      listEnd: '2026-12-15T00:00:00-05:00',
      first: '2026-12-14T14:00:00.000Z'
    },
    {
      end: '2026-12-10T05:00:00.000Z',
      listEnd: '2026-12-05T00:00:00-05:00',
      first: '2026-12-03T15:00:00.000Z'
    },
    {
      from: '2026-12-01',
      end: '2026-12-10T05:00:00.000Z',
      listEnd: '2026-12-05T00:00:00-05:00',
      first: '2026-12-03T15:00:00.000Z'
    },
    {
      from: '2026-12-03T16:00:00Z',
      end: '2026-12-10T05:00:00.000Z',
      listEnd: '2026-12-05T00:00:00-05:00',
      first: '2026-12-03T16:00:00.000Z'
    },
    {
      from: '2026-12-14',
      to: '2026-12-15',
      end: '2026-12-16T05:00:00.000Z',
      listEnd: '2026-12-16T00:00:00-05:00',
      first: '2026-12-14T14:00:00.000Z'
    }
  ]) {
    const bounds = {
      now: Date.parse(now),
      ...(from ? { from } : {}),
      ...(to ? { to } : {})
    }
    const listed = await listCalendarEvents(api, bounds)
    expect(listed.to).toBe(listEnd)
    const view = await suggestCalendarTime(api, { ...bounds, with: [], duration: '30m' })
    expect(view.to).toBe(end)
    expect(view.slots[0]?.start).toBe(first)
  }
})
