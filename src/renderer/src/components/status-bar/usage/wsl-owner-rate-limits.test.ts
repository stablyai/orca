import { expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { wslOwnerRateLimits } from './wsl-owner-rate-limits'

function reading(provider: ProviderRateLimits['provider']): ProviderRateLimits {
  return {
    provider,
    session: { usedPercent: 43, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: 1,
    error: null,
    status: 'ok'
  }
}

it("shows usage read with a key saved here for a WSL host, but not another tool's sign-in", () => {
  const minimax = reading('minimax')
  const deepseek = reading('deepseek')
  const pending = { kind: 'pending' } as const
  const state = wslOwnerRateLimits(
    createEmptyRateLimitState({
      minimax,
      minimaxApiKeyConfigured: true,
      deepseek,
      deepseekApiKeyConfigured: true,
      kimi: reading('kimi')
    }),
    'Ubuntu',
    { claude: pending, codex: pending, antigravity: pending },
    { ownerLabel: 'Ubuntu', notShown: 'not shown' }
  )

  expect(state.minimax).toBe(minimax)
  expect(state.minimaxApiKeyConfigured).toBe(true)
  expect(state.deepseek).toBe(deepseek)
  expect(state.deepseekApiKeyConfigured).toBe(true)
  expect(state.kimi).toMatchObject({ status: 'error', error: 'not shown' })
})

it('hides a failed WSL Copilot read when Copilot is not set up on this desktop', () => {
  const pending = { kind: 'pending' } as const
  const state = wslOwnerRateLimits(
    createEmptyRateLimitState({ copilotAuthConfigured: false }),
    'Ubuntu',
    {
      claude: pending,
      codex: pending,
      antigravity: pending,
      copilot: { kind: 'failed', reason: 'unreachable' }
    },
    { ownerLabel: 'Ubuntu', notShown: 'not shown' }
  )

  expect(state.copilot).toBeNull()
  expect(state.copilotAuthConfigured).toBe(false)
})

it('keeps a fail-closed placeholder when a WSL Copilot read fails and desktop Copilot is set up', () => {
  const pending = { kind: 'pending' } as const
  const state = wslOwnerRateLimits(
    createEmptyRateLimitState({ copilot: reading('copilot'), copilotAuthConfigured: true }),
    'Ubuntu',
    {
      claude: pending,
      codex: pending,
      antigravity: pending,
      copilot: { kind: 'failed', reason: 'unreachable' }
    },
    { ownerLabel: 'Ubuntu', notShown: 'not shown' }
  )

  expect(state.copilot).toMatchObject({
    status: 'error',
    usageMetadata: { unverifiableOwner: true }
  })
})
