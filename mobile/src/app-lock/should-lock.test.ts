import { describe, expect, it } from 'vitest'
import { shouldLock } from './should-lock'

const MINUTE = 60_000
const base = { enabled: true, backgroundedAt: 1_000_000, delayMs: 5 * MINUTE }

describe('shouldLock', () => {
  it('never locks while the lock is off', () => {
    expect(shouldLock({ ...base, enabled: false, now: base.backgroundedAt + 60 * MINUTE })).toBe(
      false
    )
  })

  it('stays unlocked before the delay has passed', () => {
    expect(shouldLock({ ...base, now: base.backgroundedAt + 4 * MINUTE })).toBe(false)
  })

  it('locks once the delay has passed', () => {
    expect(shouldLock({ ...base, now: base.backgroundedAt + 5 * MINUTE })).toBe(true)
  })

  it('locks immediately when the delay is zero', () => {
    expect(shouldLock({ ...base, delayMs: 0, now: base.backgroundedAt })).toBe(true)
  })

  it('does not lock a launch that never backgrounded', () => {
    expect(
      shouldLock({ ...base, backgroundedAt: null, now: base.backgroundedAt + 60 * MINUTE })
    ).toBe(false)
  })

  it('locks rather than skips when the clock moves backwards', () => {
    expect(shouldLock({ ...base, now: base.backgroundedAt - MINUTE })).toBe(true)
  })
})
