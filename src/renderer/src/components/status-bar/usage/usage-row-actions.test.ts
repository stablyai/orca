import { expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { canOfferReset } from './usage-row-actions'

const NOW = 1_800_000_000_000

it('offers a Codex reset only while a live limit is used up, once told the time', () => {
  const codex = (weeklyUsed: number): ProviderRateLimits => ({
    provider: 'codex',
    session: { usedPercent: 100, windowMinutes: 300, resetsAt: NOW, resetDescription: null },
    weekly: {
      usedPercent: weeklyUsed,
      windowMinutes: 10_080,
      resetsAt: NOW + 1,
      resetDescription: null
    },
    rateLimitResetCredits: { availableCount: 1, nextExpiresAt: null },
    updatedAt: NOW - 1,
    error: null,
    status: 'ok'
  })

  expect(canOfferReset(codex(35), { canRedeemReset: true, now: NOW - 1 })).toBe(true)
  expect(canOfferReset(codex(35), { canRedeemReset: true, now: NOW })).toBe(false)
  expect(canOfferReset(codex(100), { canRedeemReset: true, now: NOW })).toBe(true)
  expect(canOfferReset(codex(35), { canRedeemReset: true })).toBe(true)
})
