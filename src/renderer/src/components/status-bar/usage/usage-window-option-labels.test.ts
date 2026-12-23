import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { buildUsageWindowOptions } from './usage-window-option-labels'

const t = (_key: string, fallback: string): string => fallback

function limitsWithSession(minutes: number): ProviderRateLimits {
  return {
    provider: 'gemini',
    status: 'ok',
    session: { usedPercent: 10, windowMinutes: minutes, resetsAt: null, resetDescription: null },
    weekly: null,
    monthly: null,
    updatedAt: 1,
    error: null
  }
}

describe('buildUsageWindowOptions session label', () => {
  it('labels the session option from its reported window duration', () => {
    expect(
      buildUsageWindowOptions(limitsWithSession(60), t).find((o) => o.value === 'session')?.label
    ).toBe('1h')
    expect(
      buildUsageWindowOptions(limitsWithSession(300), t).find((o) => o.value === 'session')?.label
    ).toBe('5h')
  })

  it('falls back to a generic session label when limits are unavailable for a saved pin', () => {
    const option = buildUsageWindowOptions(null, t, 'session').find((o) => o.value === 'session')
    expect(option?.label).toBe('5h window')
  })
})
