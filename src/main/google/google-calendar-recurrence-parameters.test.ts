import { expect, it } from 'vitest'
import { recurrenceRule } from './google-event-time'

it('preserves recurrence property parameters without adding an RRULE prefix', () => {
  expect(recurrenceRule('RDATE;VALUE=DATE:20261210,20261212')).toBe(
    'RDATE;VALUE=DATE:20261210,20261212'
  )
  expect(recurrenceRule('EXDATE;TZID=America/New_York:20261210T100000')).toBe(
    'EXDATE;TZID=America/New_York:20261210T100000'
  )
  expect(recurrenceRule('FREQ=WEEKLY;COUNT=3')).toBe('RRULE:FREQ=WEEKLY;COUNT=3')
  expect(() => recurrenceRule('RDATE;VALUE=DATE:20261210\nEXDATE:20261212')).toThrow(
    '--repeat takes an RRULE'
  )
})
