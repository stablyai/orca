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
  it('keeps the format absent when the flag is absent', () => {
    expect(getOptionalImageFormatFlag(new Map(), 'format')).toBeUndefined()
  })

  it('keeps jpg working as jpeg', () => {
    expect(getOptionalImageFormatFlag(new Map([['format', 'JPG']]), 'format')).toBe('jpeg')
  })

  // Why: callers fall back to png, so an unset shell variable must fail here instead of saving a png.
  it('rejects an empty format instead of falling back to png', () => {
    expect(() => getOptionalImageFormatFlag(new Map([['format', '']]), 'format')).toThrow(
      '--format must be png or jpeg'
    )
  })
})
