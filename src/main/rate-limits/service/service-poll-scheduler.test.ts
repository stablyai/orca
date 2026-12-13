import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ActiveProviderState, InternalRateLimitState } from './service-types'
import { collectActiveProviderStates, planActiveWindowRefresh } from './service-poll-scheduler'

const NOW = 1_800_000_000_000

function reading(
  provider: ProviderRateLimits['provider'],
  status: ProviderRateLimits['status']
): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: NOW,
    error: null,
    status
  }
}

const ALL_ACTIVE = () => true

// Fresh-ok states for every non-CodeBuddy slot: the planner must skip them so the verdicts
// below are driven by CodeBuddy alone, not by whatever else happens to be missing.
function freshStates(): Omit<InternalRateLimitState, 'codebuddy'> {
  const slots = [
    ['claude', 'claude'],
    ['codex', 'codex'],
    ['gemini', 'gemini'],
    ['opencodeGo', 'opencode-go'],
    ['kimi', 'kimi'],
    ['minimax', 'minimax'],
    ['grok', 'grok'],
    ['antigravity', 'antigravity'],
    ['cursor', 'cursor'],
    ['copilot', 'copilot'],
    ['zcode', 'zcode'],
    ['muse', 'muse'],
    ['deepseek', 'deepseek']
  ] as const
  return Object.fromEntries(
    slots.map(([slot, provider]) => [slot, reading(provider, 'ok')])
  ) as Omit<InternalRateLimitState, 'codebuddy'>
}

function plan(activeProviders: readonly ActiveProviderState[]): { kind: 'full' | 'none' } {
  const result = planActiveWindowRefresh({
    now: NOW + 30_000,
    activeProviders,
    codexGateIsRecent: () => false,
    isAntigravityLaneBusy: false,
    shouldSkipAutomatedFetch: () => false,
    // Checked just now, so fresh-ok providers fall through and never force a full plan.
    providerCheckedAt: () => NOW + 30_000,
    isRetryAfterActive: () => false,
    failureRetryDue: () => false
  })
  expect(result.kind === 'full' || result.kind === 'none').toBe(true)
  return result as { kind: 'full' | 'none' }
}

describe('collectActiveProviderStates', () => {
  it('keeps CodeBuddy in the active scheduling table so re-enabling can trigger its lane', () => {
    const state: InternalRateLimitState = { ...freshStates(), codebuddy: null }
    const states = collectActiveProviderStates(state, ALL_ACTIVE, true)
    const codebuddy = states.find((state) => state.provider === 'codebuddy')
    // A missing reading must reach the planner, or a re-enabled lane never refreshes until the next timed poll.
    expect(codebuddy).toEqual({ provider: 'codebuddy', limits: null })

    // Every other provider is fresh-ok; the full plan fires because CodeBuddy alone is unread.
    expect(plan(states).kind).toBe('full')

    // Without CodeBuddy in the table the very same window would need no fetch at all.
    const withoutCodebuddy = states.filter((state) => state.provider !== 'codebuddy')
    expect(plan(withoutCodebuddy).kind).toBe('none')
  })
})
