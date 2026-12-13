import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { collectActiveProviderStates, planActiveWindowRefresh } from './service-poll-scheduler'

function reading(
  provider: ProviderRateLimits['provider'],
  status: ProviderRateLimits['status']
): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: null,
    status
  }
}

const ALL_ACTIVE = () => true

describe('collectActiveProviderStates', () => {
  it('keeps CodeBuddy in the active scheduling table so re-enabling can trigger its lane', () => {
    const states = collectActiveProviderStates(
      {
        claude: reading('claude', 'ok'),
        codex: reading('codex', 'ok'),
        gemini: null,
        opencodeGo: null,
        kimi: null,
        minimax: null,
        grok: null,
        antigravity: null,
        cursor: null,
        copilot: null,
        zcode: null,
        muse: null,
        deepseek: null,
        codebuddy: null
      },
      ALL_ACTIVE,
      true
    )
    const codebuddy = states.find((state) => state.provider === 'codebuddy')
    // A missing reading must reach the planner, or a re-enabled lane never refreshes until the next timed poll.
    expect(codebuddy).toEqual({ provider: 'codebuddy', limits: null })
    const plan = planActiveWindowRefresh({
      now: Date.now(),
      activeProviders: states,
      codexGateIsRecent: () => false,
      isAntigravityLaneBusy: false,
      shouldSkipAutomatedFetch: () => false,
      providerCheckedAt: () => Date.now(),
      isRetryAfterActive: () => false,
      failureRetryDue: () => false
    })
    expect(plan).toEqual({ kind: 'full' })
  })
})
