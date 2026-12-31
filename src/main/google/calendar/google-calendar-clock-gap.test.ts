import { describe, expect, it } from 'vitest'
import { GoogleToolError } from '../google-api-client'
import { parseEventTime } from './google-event-time'
import { windowBound } from './google-time-zone'

it('uses the first occurrence of a repeated time unless an offset selects the second', () => {
  const zone = 'Europe/Berlin'
  const local = '2027-10-31T02:30'
  expect(parseEventTime(local, zone, '--start')).toEqual({
    kind: 'time',
    ms: Date.parse('2027-10-31T00:30:00Z')
  })
  expect(windowBound(`${local}+01:00`, zone, false)).toBe('2027-10-31T01:30:00.000Z')
  expect(windowBound('2027-04-04T01:45', 'Australia/Lord_Howe', false)).toBe(
    '2027-04-03T14:45:00.000Z'
  )
})

describe('a wall-clock time the zone skips', () => {
  it('is refused as an event time, and bounds a window at the clock change', () => {
    for (const [value, zone, change] of [
      ['2027-03-14T02:30', 'America/New_York', '2027-03-14T07:00:00.000Z'],
      ['2027-10-03T02:15', 'Australia/Lord_Howe', '2027-10-02T15:30:00.000Z'],
      ['2011-12-30T12:00', 'Pacific/Apia', '2011-12-30T10:00:00.000Z']
    ]) {
      expect(() => parseEventTime(value, zone, '--start')).toThrow(GoogleToolError)
      expect(windowBound(value, zone, false)).toBe(change)
      expect(windowBound(value, zone, true)).toBe(change)
    }
  })

  it('still reads the times around a clock change', () => {
    const at = (value: string, zone: string) => parseEventTime(value, zone, '--start')
    expect(at('2027-03-14T01:59', 'America/New_York')).toEqual({
      kind: 'time',
      ms: Date.parse('2027-03-14T06:59:00Z')
    })
    expect(at('2027-03-14T03:00', 'America/New_York')).toEqual({
      kind: 'time',
      ms: Date.parse('2027-03-14T07:00:00Z')
    })
    expect(at('2027-10-03T02:30', 'Australia/Lord_Howe')).toEqual({
      kind: 'time',
      ms: Date.parse('2027-10-02T15:30:00Z')
    })
    expect(at('2027-11-07T01:30', 'America/New_York')).toEqual({
      kind: 'time',
      ms: Date.parse('2027-11-07T05:30:00Z')
    })
  })
})
