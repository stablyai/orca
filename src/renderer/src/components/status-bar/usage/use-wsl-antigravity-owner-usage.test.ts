import { expect, it } from 'vitest'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isChatBillingOnlyPush } from './use-wsl-antigravity-owner-usage'

const reading = (
  provider: ProviderRateLimits['provider'],
  updatedAt: number,
  usageMetadata?: ProviderRateLimits['usageMetadata']
): ProviderRateLimits => ({
  provider,
  session: null,
  weekly: null,
  updatedAt,
  error: null,
  status: 'ok',
  usageMetadata
})

it('does not treat a chat billing change as a poll tick, unless a reading also moved', () => {
  const plan = createEmptyRateLimitState({
    antigravity: reading('antigravity', 1),
    claude: reading('claude', 1)
  })
  const billed = {
    ...plan,
    antigravity: reading('antigravity', 1, { chatBilledMethod: 'gemini-api-key' })
  }
  expect(isChatBillingOnlyPush(plan, billed)).toBe(true)
  expect(isChatBillingOnlyPush(billed, plan)).toBe(true)
  expect(isChatBillingOnlyPush(plan, { ...billed, claude: reading('claude', 2) })).toBe(false)
  expect(isChatBillingOnlyPush(plan, { ...plan, claude: reading('claude', 2) })).toBe(false)
  expect(isChatBillingOnlyPush(plan, { ...plan })).toBe(false)
})
