import { describe, expect, it } from 'vitest'
import { getOptionalImageFormatFlag, getOptionalMouseButtonFlag } from './flags'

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

describe('getOptionalImageFormatFlag', () => {
  it('accepts png and jpeg spellings', () => {
    expect(getOptionalImageFormatFlag(new Map([['format', 'PNG']]), 'format')).toBe('png')
    expect(getOptionalImageFormatFlag(new Map([['format', 'jpg']]), 'format')).toBe('jpeg')
  })

  it('treats a missing flag as omitted', () => {
    expect(getOptionalImageFormatFlag(new Map(), 'format')).toBeUndefined()
  })

  it('rejects an empty format instead of falling back to png', () => {
    expect(() => getOptionalImageFormatFlag(new Map([['format', '']]), 'format')).toThrow(
      '--format must be png or jpeg'
    )
    expect(() =>
      getOptionalImageFormatFlag(new Map([['screenshot-format', '']]), 'screenshot-format')
    ).toThrow('--screenshot-format must be png or jpeg')
  })
})
