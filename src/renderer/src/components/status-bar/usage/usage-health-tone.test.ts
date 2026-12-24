import { expect, it } from 'vitest'
import { isUsageDimmed, usageFill } from './usage-health-tone'

// used %, tone, width in Used, width in Left
it.each([
  [0, 'healthy', 0, 100],
  [79, 'healthy', 79, 21],
  [80, 'warning', 80, 20],
  [99, 'warning', 99, 1],
  [99.4, 'warning', 99, 1],
  [99.6, 'spent', 100, 100],
  [100, 'spent', 100, 100]
])('fills %s%% used as %s, %s wide in Used and %s in Left', (used, tone, usedWidth, leftWidth) => {
  expect(usageFill(used, 'used')).toMatchObject({ tone, width: usedWidth })
  expect(usageFill(used, 'remaining')).toMatchObject({ tone, width: leftWidth })
})

it('never draws a bar for a missing number', () => {
  expect(usageFill(Number.NaN, 'used')).toBeNull()
  expect(usageFill(Number.NaN, 'remaining', 'plain')).toBeNull()
})

it('keeps a spent limit red and undimmed while another spent limit blocks it', () => {
  expect(usageFill(12, 'used', 'health', true)).toMatchObject({ tone: 'plain', width: 12 })
  expect(isUsageDimmed(12, true)).toBe(true)
  expect(usageFill(100, 'remaining', 'health', true)).toMatchObject({ tone: 'spent', width: 100 })
  expect(isUsageDimmed(100, true)).toBe(false)
})

it('leaves grey meters as they were at the limit', () => {
  expect(usageFill(100, 'used', 'plain')).toMatchObject({ tone: 'plain', width: 100 })
  expect(usageFill(100, 'remaining', 'plain')).toMatchObject({ tone: 'plain', width: 0 })
})
