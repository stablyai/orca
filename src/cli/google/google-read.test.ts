import { describe, expect, it } from 'vitest'
import { assertCalendarListFlags } from './google-read'

describe('assertCalendarListFlags', () => {
  it('refuses --calendars combined with --from and --to', () => {
    expect(() =>
      assertCalendarListFlags(
        new Map<string, string | boolean>([
          ['calendars', true],
          ['from', '2027-01-01'],
          ['to', '2027-01-07']
        ])
      )
    ).toThrow('--calendars lists your calendars and cannot be combined with --from, --to.')
  })

  it('refuses --calendars combined with --calendar or --page', () => {
    expect(() =>
      assertCalendarListFlags(
        new Map<string, string | boolean>([
          ['calendars', true],
          ['calendar', 'work']
        ])
      )
    ).toThrow('--calendars lists your calendars and cannot be combined with --calendar.')

    expect(() =>
      assertCalendarListFlags(
        new Map<string, string | boolean>([
          ['calendars', true],
          ['page', 'token-2']
        ])
      )
    ).toThrow('--calendars lists your calendars and cannot be combined with --page.')
  })

  it('allows --calendars alone or with --account', () => {
    expect(() =>
      assertCalendarListFlags(
        new Map<string, string | boolean>([
          ['calendars', true],
          ['account', 'work@example.com']
        ])
      )
    ).not.toThrow()
  })

  it('allows event query flags without --calendars', () => {
    expect(() =>
      assertCalendarListFlags(
        new Map<string, string | boolean>([
          ['from', '2027-01-01'],
          ['to', '2027-01-07'],
          ['calendar', 'work'],
          ['page', 'token-2']
        ])
      )
    ).not.toThrow()
  })
})
