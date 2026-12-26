import { describe, expect, it } from 'vitest'
import {
  getLookAroundCustomFlags,
  getLookAroundTimeZoneFlag,
  parseLookAroundInterval
} from './bot-look-around-flags'

describe('orca bot look-around set custom hours', () => {
  it.each([
    ['30m', 30],
    ['90m', 90],
    ['2h', 120],
    ['1 hour', 60]
  ])('reads --interval %s as %d minutes', (value, minutes) => {
    expect(parseLookAroundInterval(value)).toBe(minutes)
  })

  it.each(['2', 'often', '1.5h', ''])('refuses --interval %j', (value) => {
    expect(() => parseLookAroundInterval(value)).toThrow('Invalid --interval')
  })

  it.each(['interval', 'from', 'to'])('refuses an empty --%s instead of dropping it', (name) => {
    expect(() => getLookAroundCustomFlags(new Map([[name, '']]))).toThrow(`Invalid --${name}`)
  })

  it('refuses an empty --tz instead of dropping it', () => {
    expect(() => getLookAroundTimeZoneFlag(new Map([['tz', '']]))).toThrow('Unknown time zone')
  })

  it('names only the parts it was given, and no zone unless asked', () => {
    const flags = new Map<string, string | boolean>([['to', '17:30']])
    expect(getLookAroundCustomFlags(flags)).toEqual({ custom: { to: '17:30' } })
    expect(getLookAroundCustomFlags(new Map())).toEqual({})
    expect(getLookAroundTimeZoneFlag(new Map())).toEqual({})
  })

  it('refuses a time that is not 24-hour and a zone that is not IANA', () => {
    expect(() => getLookAroundCustomFlags(new Map([['from', '9am']]))).toThrow('--from')
    expect(() => getLookAroundTimeZoneFlag(new Map([['tz', 'Shanghai']]))).toThrow(
      'Unknown time zone'
    )
  })
})
