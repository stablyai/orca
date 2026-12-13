import { describe, expect, it } from 'vitest'
import {
  filterTimeZones,
  knownTimeZones,
  timeZoneLabel,
  timeZoneOption
} from './cloud-bot-time-zones'

describe('time zones as places', () => {
  it('names a zone by its city with its winter and summer abbreviations', () => {
    const newYork = timeZoneOption('America/New_York', 'en-US', 2027)
    expect(newYork).toMatchObject({ city: 'New York', region: 'America', abbreviations: 'EST/EDT' })
    expect(timeZoneLabel(newYork)).toBe('New York (EST/EDT)')
    expect(timeZoneLabel(timeZoneOption('UTC', 'en-US', 2027))).toBe('UTC')
  })

  it('finds a zone by city, abbreviation or id, and always lists the ones it must show', () => {
    const options = ['America/New_York', 'America/Argentina/Buenos_Aires', 'Asia/Tokyo'].map(
      (zone) => timeZoneOption(zone, 'en-US', 2027)
    )
    expect(filterTimeZones(options, 'buenos').map((o) => o.zone)).toEqual([
      'America/Argentina/Buenos_Aires'
    ])
    expect(filterTimeZones(options, 'edt').map((o) => o.zone)).toEqual(['America/New_York'])
    expect(filterTimeZones(options, 'asia/tok').map((o) => o.zone)).toEqual(['Asia/Tokyo'])
    expect(knownTimeZones(['Etc/GMT+5'])).toEqual(expect.arrayContaining(['UTC', 'Etc/GMT+5']))
  })
})
