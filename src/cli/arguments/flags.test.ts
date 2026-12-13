import { describe, expect, it } from 'vitest'
import { getOptionalMouseButtonFlag } from './flags'

describe('getOptionalMouseButtonFlag', () => {
  it('lowercases a known button', () => {
    expect(getOptionalMouseButtonFlag(new Map([['button', 'Forward']]), 'button')).toBe('forward')
  })

  it('rejects an unknown button instead of letting the browser press left', () => {
    expect(() => getOptionalMouseButtonFlag(new Map([['button', 'rigth']]), 'button')).toThrow(
      '--button must be one of: left, right, middle, back, forward'
    )
  })

  it('rejects an empty button instead of letting the browser press left', () => {
    expect(() => getOptionalMouseButtonFlag(new Map([['button', '']]), 'button')).toThrow(
      '--button must be one of: left, right, middle, back, forward'
    )
  })
})
