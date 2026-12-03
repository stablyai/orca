import { expect, it } from 'vitest'
import { windowBound } from './google-time-zone'

it('requires an explicit offset for calendar window times while keeping calendar-local days', () => {
  expect(windowBound('2026-12-03T10:00:00', 'Asia/Shanghai', false)).toBeNull()
  expect(windowBound('2026-12-03T10:00:00Z', 'Asia/Shanghai', false)).toBe('2026-12-03T10:00:00Z')
  expect(windowBound('2026-12-03T10:00:00-05:00', 'Asia/Shanghai', true)).toBe(
    '2026-12-03T10:00:00-05:00'
  )
  expect(windowBound('2026-12-03', 'Asia/Shanghai', false)).toBe('2026-12-03T00:00:00+08:00')
})
