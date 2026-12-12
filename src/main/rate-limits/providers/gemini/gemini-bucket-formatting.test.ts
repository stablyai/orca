import { expect, it } from 'vitest'
import { buildRateLimitBucket } from './gemini-bucket-formatting'
import { accountCapacity } from '../../../../shared/agent-accounts/account-capacity'

it('preserves fractional remaining quota until the provider reports exhaustion', () => {
  const now = Date.UTC(2026, 11, 11)
  const capacity = (remainingFraction: number) =>
    accountCapacity(
      {
        provider: 'gemini',
        status: 'ok',
        error: null,
        updatedAt: now,
        weekly: null,
        session: buildRateLimitBucket({
          remainingFraction,
          resetTime: new Date(now + 60_000).toISOString(),
          modelId: 'gemini-3.1-pro'
        })
      },
      undefined,
      now
    )
  expect(capacity(0.001).status).toBe('available')
  expect(capacity(0.001).windows[0]?.reservedPercent).toBe(0)
  expect(capacity(0).status).toBe('exhausted')
})
