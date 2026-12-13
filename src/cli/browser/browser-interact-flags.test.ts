import { describe, expect, it } from 'vitest'
import {
  getOptionalElementTargetFlag,
  getOptionalMouseClickButtonFlag
} from './browser-interact-flags'

describe('getOptionalMouseClickButtonFlag', () => {
  it('rejects an empty button instead of letting the runtime click left', () => {
    expect(() => getOptionalMouseClickButtonFlag(new Map([['button', '']]))).toThrow(
      '--button must be one of: left, right, middle'
    )
  })
})

describe('getOptionalElementTargetFlag', () => {
  it('rejects an empty --element instead of reading the whole page', () => {
    expect(() => getOptionalElementTargetFlag(new Map([['element', '']]))).toThrow(
      'Missing value for --element'
    )
  })

  it('rejects an empty --selector instead of reading the whole page', () => {
    expect(() => getOptionalElementTargetFlag(new Map([['selector', '']]))).toThrow(
      'Missing value for --selector'
    )
  })

  it('still reads the page when no element flag is given', () => {
    expect(getOptionalElementTargetFlag(new Map())).toBeUndefined()
  })
})
