import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import {
  getAntigravityStatusBarToggleAction,
  isAntigravityStatusBarToggleChecked,
  isUsageEmptyState
} from './status-bar-provider-visibility'

function unavailable(provider: ProviderRateLimits['provider']): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: 1,
    error: null,
    status: 'unavailable'
  }
}

const settledProviders = createEmptyRateLimitState({
  claude: unavailable('claude'),
  codex: unavailable('codex'),
  opencodeGo: unavailable('opencode-go'),
  kimi: unavailable('kimi'),
  minimax: unavailable('minimax'),
  grok: unavailable('grok'),
  cursor: unavailable('cursor'),
  zcode: unavailable('zcode'),
  muse: unavailable('muse')
})

describe('isUsageEmptyState Kimchi compatibility', () => {
  it('treats an older host without Kimchi as absent, not pending', () => {
    expect(isUsageEmptyState({ ...settledProviders, kimchi: null }, {})).toBe(true)
  })

  it('keeps a genuine Kimchi fetch pending', () => {
    expect(
      isUsageEmptyState(
        {
          ...settledProviders,
          kimchi: {
            ...unavailable('kimchi'),
            updatedAt: 0,
            status: 'fetching'
          }
        },
        {}
      )
    ).toBe(false)
  })
})

const states = [true, false].flatMap((antigravityUsageEnabled) =>
  [true, false].map((itemVisible) => ({ antigravityUsageEnabled, itemVisible }))
)

it('never changes or requests this device opt-in from a remote-owned Antigravity toggle', () => {
  for (const state of states) {
    const remote = { ...state, remoteOwned: true }
    expect(getAntigravityStatusBarToggleAction(remote)).toBe('toggle-item')
    expect(isAntigravityStatusBarToggleChecked(remote)).toBe(state.itemVisible)
  }
})

it('gates local Antigravity usage behind consent and stops polling when the item is hidden', () => {
  const action = (antigravityUsageEnabled: boolean, itemVisible: boolean) =>
    getAntigravityStatusBarToggleAction({
      remoteOwned: false,
      antigravityUsageEnabled,
      itemVisible
    })
  expect(action(false, false)).toBe('request-enable')
  expect(action(false, true)).toBe('request-enable')
  expect(action(true, true)).toBe('disable-and-hide')
  expect(action(true, false)).toBe('toggle-item')
})
