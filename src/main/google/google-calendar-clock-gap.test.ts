import { expect, it } from 'vitest'
import { parseEventTime } from './google-event-time'
import { windowBound } from './google-time-zone'

it('refuses event times skipped by a daylight-saving transition instead of moving the event backwards', () => {
  expect(() => parseEventTime('2027-03-14T02:30', 'America/New_York', '--start')).toThrow(
    '--start takes a real clock time'
  )
  // Lord Howe advances by half an hour, so checking only whole-hour DST gaps is not enough.
  expect(() => parseEventTime('2027-10-03T02:15', 'Australia/Lord_Howe', '--end')).toThrow(
    '--end takes a real clock time'
  )
  expect(parseEventTime('2027-03-14T03:30', 'America/New_York', '--start')).toEqual({
    kind: 'time',
    ms: Date.parse('2027-03-14T07:30:00Z')
  })
})

it('rejects nonexistent local window bounds while keeping explicit instants and date-only bounds', () => {
  expect(windowBound('2027-03-14T02:30', 'America/New_York', false)).toBeNull()
  expect(windowBound('2027-03-14T02:30-05:00', 'America/New_York', false)).toBe(
    '2027-03-14T07:30:00.000Z'
  )
  expect(windowBound('2027-03-14', 'America/New_York', false)).toBe('2027-03-14T00:00:00-05:00')
})
