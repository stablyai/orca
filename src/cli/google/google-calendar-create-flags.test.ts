import { describe, expect, it } from 'vitest'
import { calendarCreateRepeat } from './google-calendar-create-flags'

const flags = (value?: string | boolean): Map<string, string | boolean> =>
  new Map(value === undefined ? [] : [['repeat', value]])

describe('calendarCreateRepeat', () => {
  it('treats an omitted --repeat as a one-off event', () => {
    expect(calendarCreateRepeat(flags())).toBeUndefined()
  })

  it('rejects a supplied but blank --repeat before the write', () => {
    expect(() => calendarCreateRepeat(flags(''))).toThrow('Missing value for --repeat')
    expect(() => calendarCreateRepeat(flags('   '))).toThrow('Missing value for --repeat')
  })

  it('keeps a valid RRULE', () => {
    expect(calendarCreateRepeat(flags('FREQ=WEEKLY;BYDAY=TU;COUNT=6'))).toBe(
      'FREQ=WEEKLY;BYDAY=TU;COUNT=6'
    )
  })
})
