import { expect, it } from 'vitest'
import { timeObjectValue, dateTimestampMs } from './session-record-time'

it('discards timestamps outside the Date range without losing valid fractional milliseconds', () => {
  expect(timeObjectValue({ created: 1e20 }, 'created')).toBeNull()
  expect(dateTimestampMs(8_640_000_000_000_001)).toBeNaN()
  expect(dateTimestampMs(8_640_000_000_000_000)).toBe(8_640_000_000_000_000)
  expect(dateTimestampMs(1_784_109_600_000.25)).toBe(1_784_109_600_000.25)
})
