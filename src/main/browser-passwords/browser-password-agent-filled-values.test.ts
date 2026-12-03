import { beforeEach, describe, expect, it } from 'vitest'
import {
  browserPasswordAgentFilledValues,
  forgetBrowserPasswordAgentFilledValues,
  rememberBrowserPasswordAgentFilledValue,
  resetBrowserPasswordAgentFilledValuesForTests
} from './browser-password-agent-filled-values'

// Made up for these tests only.
const LONG = 'e2e-Vt9kq-lantern-4417-zz'
const SHORT = 'e2e-Qx3mw-8820'

describe('browser password agent filled values', () => {
  beforeEach(() => resetBrowserPasswordAgentFilledValuesForTests())

  it('lists every live tab value once, longest first', () => {
    rememberBrowserPasswordAgentFilledValue(1, SHORT)
    rememberBrowserPasswordAgentFilledValue(2, LONG)
    rememberBrowserPasswordAgentFilledValue(2, SHORT)
    rememberBrowserPasswordAgentFilledValue(2, LONG)
    rememberBrowserPasswordAgentFilledValue(3, '')
    expect(browserPasswordAgentFilledValues()).toEqual([LONG, SHORT])
  })

  it('forgets only the destroyed tab, keeping a value another tab still holds', () => {
    rememberBrowserPasswordAgentFilledValue(1, SHORT)
    rememberBrowserPasswordAgentFilledValue(2, LONG)
    rememberBrowserPasswordAgentFilledValue(2, SHORT)
    forgetBrowserPasswordAgentFilledValues(2)
    expect(browserPasswordAgentFilledValues()).toEqual([SHORT])
    forgetBrowserPasswordAgentFilledValues(1)
    expect(browserPasswordAgentFilledValues()).toEqual([])
  })

  it('keeps the same list object while nothing changes, so the scrub can reuse its matcher', () => {
    rememberBrowserPasswordAgentFilledValue(1, LONG)
    const first = browserPasswordAgentFilledValues()
    rememberBrowserPasswordAgentFilledValue(1, LONG)
    forgetBrowserPasswordAgentFilledValues(9)
    expect(browserPasswordAgentFilledValues()).toBe(first)
  })
})
