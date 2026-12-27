import { describe, expect, it } from 'vitest'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { ActiveProviderState } from './service-types'
import { collectActiveProviderStates, planActiveWindowRefresh } from './service-poll-scheduler'

const NOW = 1_800_000_000_000

function plan(activeProviders: readonly ActiveProviderState[]) {
  return planActiveWindowRefresh({
    now: NOW + 30_000,
    activeProviders,
    codexGateIsRecent: () => false,
    isAntigravityLaneBusy: false,
    shouldSkipAutomatedFetch: () => false,
    providerCheckedAt: () => NOW + 30_000,
    isRetryAfterActive: () => false,
    failureRetryDue: () => false
  })
}

describe('collectActiveProviderStates', () => {
  it('plans a lane read when CodeBuddy alone is re-enabled', () => {
    const states = collectActiveProviderStates(
      createEmptyRateLimitState(),
      (p) => p === 'codebuddy',
      true
    )
    expect(plan(states)).toEqual({ kind: 'providers', providers: ['codebuddy'] })
  })
})
