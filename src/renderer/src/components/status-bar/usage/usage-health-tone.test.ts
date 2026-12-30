import { expect, it } from 'vitest'
import { isUsageDimmed, usageFill } from './usage-health-tone'

// used %, tone, width in Used, in Left, and in Left where a spent limit fills its bar
it.each([
  [0, 'healthy', 0, 100, 100],
  [79, 'healthy', 79, 21, 21],
  [80, 'warning', 80, 20, 20],
  [99, 'warning', 99, 1, 1],
  [99.4, 'warning', 99, 1, 1],
  [99.6, 'spent', 100, 0, 100],
  [100, 'spent', 100, 0, 100]
])('fills %s%% used as %s: %s in Used, %s in Left, %s filled', (used, tone, inUsed, left, full) => {
  expect(usageFill(used, 'used')).toMatchObject({ tone, width: inUsed })
  expect(usageFill(used, 'remaining')).toMatchObject({ tone, width: left })
  expect(usageFill(used, 'remaining', 'health', true)).toMatchObject({ tone, width: full })
})

it('never draws a bar for a missing number', () => {
  expect(usageFill(Number.NaN, 'used')).toBeNull()
  expect(usageFill(Number.NaN, 'remaining', 'plain', true)).toBeNull()
})

it('dims a blocked limit, but not a spent one where spent limits fill their bar', () => {
  expect(isUsageDimmed(12, true, true)).toBe(true)
  expect(isUsageDimmed(100, true, true)).toBe(false)
  expect(isUsageDimmed(100, true, false)).toBe(true)
  expect(isUsageDimmed(100, false, false)).toBe(false)
})
