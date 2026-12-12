import { describe, expect, it } from 'vitest'
import { GoogleToolError } from './google-api-client'
import { validTimeZone } from './google-event-time'

describe('the Calendar --tz flag', () => {
  it('refuses a fixed offset, which Google cannot take as an event time zone', () => {
    for (const offset of ['+05:30', '-05:00', '+0530']) {
      expect(() => validTimeZone(offset)).toThrow(GoogleToolError)
    }
  })

  it('still takes IANA names, including the Etc/GMT fixed zones', () => {
    expect(validTimeZone('Etc/GMT+5')).toBe('Etc/GMT+5')
    expect(validTimeZone(' America/New_York ')).toBe('America/New_York')
    expect(validTimeZone('UTC')).toBe('UTC')
  })
})
