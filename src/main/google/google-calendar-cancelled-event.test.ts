import { expect, it } from 'vitest'
import { GoogleToolError, type GoogleApi } from './google-api-client'
import { getCalendarEvent } from './google-calendar-read'

const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
const apiReturning = (event: unknown): GoogleApi => ({
  email: 'owner@example.test',
  get: unexpected,
  bytes: unexpected,
  send: unexpected,
  find: async (_service, url, read) =>
    read(url.includes('/calendarList/') ? { id: 'primary', timeZone: 'UTC' } : event)
})

it('reports a cancelled occurrence as cancelled instead of returning its tombstone', async () => {
  const tombstone = {
    id: 'abc_20261210T150000Z',
    status: 'cancelled',
    recurringEventId: 'abc',
    originalStartTime: { dateTime: '2026-12-10T15:00:00Z' }
  }
  await expect(
    getCalendarEvent(apiReturning(tombstone), { ref: tombstone.id, now: 0 })
  ).rejects.toThrow(new GoogleToolError('That event on primary was cancelled.'))
})
