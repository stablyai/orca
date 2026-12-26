import { beforeEach, describe, expect, it } from 'vitest'
import {
  browserPasswordAgentFilledValues,
  rememberBrowserPasswordAgentFilledValue,
  resetBrowserPasswordAgentFilledValuesForTests
} from './browser-password-agent-filled-values'

// Made up for these tests only.
const LONG = 'e2e-Vt9kq-lantern-4417-zz'
const SHORT = 'e2e-Qx3mw-8820'

describe('browser password agent filled values', () => {
  beforeEach(() => resetBrowserPasswordAgentFilledValuesForTests())

  it('lists every filled value once, longest first', () => {
    rememberBrowserPasswordAgentFilledValue(SHORT)
    rememberBrowserPasswordAgentFilledValue(LONG)
    rememberBrowserPasswordAgentFilledValue(SHORT)
    rememberBrowserPasswordAgentFilledValue(LONG)
    rememberBrowserPasswordAgentFilledValue('')
    expect(browserPasswordAgentFilledValues()).toEqual([LONG, SHORT])
  })

  it('keeps the same list object while nothing changes, so the scrub can reuse its matcher', () => {
    rememberBrowserPasswordAgentFilledValue(LONG)
    const first = browserPasswordAgentFilledValues()
    rememberBrowserPasswordAgentFilledValue(LONG)
    rememberBrowserPasswordAgentFilledValue('')
    expect(browserPasswordAgentFilledValues()).toBe(first)
  })
})
