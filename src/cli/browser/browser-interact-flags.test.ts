import { describe, expect, it } from 'vitest'
import { getOptionalMouseClickButtonFlag } from './browser-interact-flags'

describe('getOptionalMouseClickButtonFlag', () => {
  it('rejects an empty button instead of letting the runtime click left', () => {
    expect(() => getOptionalMouseClickButtonFlag(new Map([['button', '']]))).toThrow(
      '--button must be one of: left, right, middle'
    )
  })
})
