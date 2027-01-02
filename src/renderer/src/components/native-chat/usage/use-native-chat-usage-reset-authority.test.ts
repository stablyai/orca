import { describe, expect, it } from 'vitest'
import type { RateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { isCodexQuotaReplenished } from './use-native-chat-usage-reset-authority'

function rateLimitsWithCodex(
  status: 'ok' | 'fetching' | 'error' | 'idle' | 'unavailable',
  usedPercent: number
): RateLimitState {
  return {
    codexTarget: { runtime: 'host', wslDistro: null },
    codex: {
      provider: 'codex',
      status,
      primaryWindow: { usedPercent, windowMinutes: 300, resetsAt: null },
      secondaryWindow: null,
      credits: null,
      error: null
    }
  } as unknown as RateLimitState
}

describe('isCodexQuotaReplenished', () => {
  it('returns true when Codex rate limits are ok and no window is exhausted', () => {
    expect(isCodexQuotaReplenished(rateLimitsWithCodex('ok', 6), 'Codex')).toBe(true)
    expect(isCodexQuotaReplenished(rateLimitsWithCodex('ok', 0))).toBe(true)
  })

  it('returns false when Codex usage window is still exhausted', () => {
    expect(isCodexQuotaReplenished(rateLimitsWithCodex('ok', 100), 'Codex')).toBe(false)
  })

  it('returns false when Codex rate limits are fetching, errored, or missing', () => {
    expect(isCodexQuotaReplenished(rateLimitsWithCodex('fetching', 6), 'Codex')).toBe(false)
    expect(isCodexQuotaReplenished(rateLimitsWithCodex('error', 6), 'Codex')).toBe(false)
    expect(isCodexQuotaReplenished(null, 'Codex')).toBe(false)
  })

  it('returns false for non-Codex agents', () => {
    expect(isCodexQuotaReplenished(rateLimitsWithCodex('ok', 6), 'Claude')).toBe(false)
  })
})
