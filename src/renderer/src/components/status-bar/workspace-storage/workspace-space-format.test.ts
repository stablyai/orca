import { describe, expect, it } from 'vitest'
import { formatCompactCount } from './workspace-space-format'

describe('formatCompactCount', () => {
  it('picks the unit and precision after rounding', () => {
    expect(formatCompactCount(999_499)).toBe('999k')
    expect(formatCompactCount(999_500)).toBe('1.0m')
    expect(formatCompactCount(9999)).toBe('10k')
    expect(formatCompactCount(9_999_999)).toBe('10m')
  })
})
