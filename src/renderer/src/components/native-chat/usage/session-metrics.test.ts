import { describe, expect, it } from 'vitest'
import { formatSessionCost, formatSessionWallClock } from './session-metrics'

describe('formatSessionCost', () => {
  it('formats USD cost with three decimals', () => {
    expect(formatSessionCost(0)).toBe('$0.000')
    expect(formatSessionCost(0.0186)).toBe('$0.019')
    expect(formatSessionCost(1.5)).toBe('$1.500')
  })
})

describe('formatSessionWallClock', () => {
  it('formats elapsed time in seconds, minutes, or hours and minutes', () => {
    expect(formatSessionWallClock(10_000, 9_000)).toBe('0s')
    expect(formatSessionWallClock(0, 42_000)).toBe('42s')
    expect(formatSessionWallClock(0, 12 * 60_000 + 15_000)).toBe('12m')
    expect(formatSessionWallClock(0, 64 * 60_000)).toBe('1h 04m')
  })
})
