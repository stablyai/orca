import { expect, it } from 'vitest'
import { windowBound } from './google-time-zone'

it("reads calendar window times without an offset in the calendar's zone", () => {
  expect(windowBound('2026-12-03T10:00:00', 'Asia/Shanghai', false)).toBe(
    '2026-12-03T02:00:00.000Z'
  )
  expect(windowBound('2026-12-03 10:00', 'Asia/Shanghai', true)).toBe('2026-12-03T02:00:00.000Z')
  expect(windowBound('2026-12-03T10:00:00.500', 'Asia/Shanghai', false)).toBe(
    '2026-12-03T02:00:00.000Z'
  )
  expect(windowBound('2026-12-03T10:00', 'America/New_York', false)).toBe(
    '2026-12-03T15:00:00.000Z'
  )
  expect(windowBound('2026-12-03T25:00', 'Asia/Shanghai', false)).toBeNull()
  expect(windowBound('2026-12-03', 'Asia/Shanghai', false)).toBe('2026-12-03T00:00:00+08:00')
})

it('normalizes calendar window times with an offset to UTC', () => {
  expect(windowBound('2026-12-03T10:00:00Z', 'Asia/Shanghai', false)).toBe(
    '2026-12-03T10:00:00.000Z'
  )
  expect(windowBound('2026-12-03T10:00:00-05:00', 'Asia/Shanghai', true)).toBe(
    '2026-12-03T15:00:00.000Z'
  )
  expect(windowBound('2026-12-03T10:00+0530', 'Asia/Shanghai', false)).toBe(
    '2026-12-03T04:30:00.000Z'
  )
  expect(windowBound('2026-12-03T10:00:00-0500', 'Asia/Shanghai', false)).toBe(
    '2026-12-03T15:00:00.000Z'
  )
  expect(windowBound('2026-12-03T10:00:00 +08:00', 'Asia/Shanghai', false)).toBeNull()
})
