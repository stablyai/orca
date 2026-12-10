import { afterEach, expect, it, vi } from 'vitest'
import { createRateLimitSlice } from './rate-limits'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { RateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('drops the kept spend when a refresh fails, so yesterday never stays on screen', async () => {
  vi.stubGlobal('window', {
    api: { rateLimits: { refreshClaudeForTarget: () => Promise.reject(new Error('offline')) } }
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const rateLimits: RateLimitState = {
    ...createEmptyRateLimitState(),
    claude: {
      provider: 'claude',
      session: null,
      weekly: null,
      updatedAt: 1,
      error: 'No subscription plan — API key billing',
      status: 'error',
      usageMetadata: { apiKeyBilling: true },
      apiSpend: {
        day: '2026-12-09',
        costUsd: 4.2,
        partlyUnpriced: false,
        tokens: 9,
        pricesKnown: true
      }
    }
  }
  let state = { rateLimits } as Record<string, unknown>
  const set = (patch: Record<string, unknown>) => {
    state = { ...state, ...patch }
  }
  const get = () => state
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the slice reads only rateLimits here.
  const slice = createRateLimitSlice(set as never, get as never, {} as never)

  await slice.refreshClaudeRateLimitsForTarget(rateLimits.claudeTarget)

  expect((state.rateLimits as RateLimitState).claude?.apiSpend).toBeNull()
})
