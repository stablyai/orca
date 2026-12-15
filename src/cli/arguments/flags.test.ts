import { describe, expect, it } from 'vitest'
import { getOptionalImageFormatFlag, getOptionalMouseButtonFlag } from './flags'

describe('getOptionalImageFormatFlag', () => {
  it.each(['format', 'screenshot-format'])(
    'rejects an empty --%s instead of defaulting to png',
    (name) => {
      expect(() => getOptionalImageFormatFlag(new Map([[name, '']]), name)).toThrow(
        `--${name} must be png or jpeg`
      )
    }
  )
})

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
