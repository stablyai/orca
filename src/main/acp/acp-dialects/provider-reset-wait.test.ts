import { describe, expect, it } from 'vitest'
import { providerResetWaitMs } from './provider-reset-wait'

describe('providerResetWaitMs', () => {
  it('keeps scanning when an earlier reset or retry phrase is not followed by a duration', () => {
    expect(
      providerResetWaitMs('Your quota resets after each billing window. Please retry in 5m30s.')
    ).toBe(330_000)
    expect(providerResetWaitMs('Retry in a moment; resets in 45s.')).toBe(45_000)
    expect(providerResetWaitMs('Quota resets in the next cycle. Resets in 2h 15m.')).toBe(
      8_100_000
    )
  })

  it('parses retry after phrasing alongside existing reset and retry in forms', () => {
    expect(providerResetWaitMs('Rate limit exceeded. Please retry after 30 seconds.')).toBe(30_000)
    expect(providerResetWaitMs('Resets in 2h30m0s.')).toBe(9_000_000)
    expect(providerResetWaitMs('Reset after 3 hours, and 5 minutes')).toBe(11_100_000)
  })

  it('returns undefined when no lead is followed by a positive duration', () => {
    expect(providerResetWaitMs('Your quota resets after each billing window.')).toBeUndefined()
    expect(providerResetWaitMs('Resets in 0s.')).toBeUndefined()
  })
})
