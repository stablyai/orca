import { expect, it } from 'vitest'
import { ProviderUsageGate } from './provider-usage-gate'
import type { InternalRateLimitState, ProviderUsagePolicy } from './service-types'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

it('restores a no-Go OpenCode spend slot when it is shown again after being hidden', () => {
  let opencodePolicy: ProviderUsagePolicy = 'configured-only'
  const gate = new ProviderUsageGate()
  gate.setProviderUsagePolicyResolver((provider) =>
    provider === 'opencode-go' ? opencodePolicy : 'enabled'
  )
  // The poll found no Go credential, so later polls skip the Go probe.
  gate.settleConfiguredOnlySkip('opencode-go', false, false)
  const spendSlot: ProviderRateLimits = {
    provider: 'opencode-go',
    session: null,
    weekly: null,
    updatedAt: 1,
    error: null,
    status: 'unavailable',
    usageMetadata: { apiKeyBilling: true },
    apiSpend: {
      day: '2026-12-10',
      costUsd: 2.75,
      partlyUnpriced: false,
      tokens: 9,
      pricesKnown: true
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reconcileState reads only gated slots.
  let state = { opencodeGo: spendSlot } as InternalRateLimitState
  gate.reconcileState(state, false, () => {})

  opencodePolicy = 'disabled'
  state = gate.reconcileState(state, false, () => {}).nextState
  opencodePolicy = 'configured-only'
  const shown = gate.reconcileState(state, false, () => {})

  expect(shown.nextState.opencodeGo).toBe(spendSlot)
  expect(shown.reEnabled).toBe(true)
})
