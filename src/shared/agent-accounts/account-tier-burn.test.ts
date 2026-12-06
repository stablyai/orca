import { expect, it } from 'vitest'
import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'
import { normalizeProviderAccountTiers } from '../settings/provider-account-tiers'
import { calculateAccountTierBurn } from './account-tier-burn'

const NOW = 1_800_000_000_000
const nextResetAt = NOW + 60_000

function reading(usedPercent: number, resetsAt = nextResetAt): ProviderRateLimits {
  return {
    provider: 'codex',
    status: 'ok',
    error: null,
    updatedAt: NOW,
    session: null,
    weekly: { usedPercent, resetsAt, windowMinutes: 10_080, resetDescription: null }
  }
}

it('normalizes tiers and totals fresh, usable weekly quota including elapsed resets', () => {
  const normalized = normalizeProviderAccountTiers({
    codex: {
      tiers: [
        { id: ' high ', name: ' Priority ', reserve: false },
        { id: 'high', name: 'Duplicate', reserve: true },
        { id: 'bad', name: ' ', reserve: true },
        { id: 'reserve', name: 'Reserve', reserve: true }
      ],
      accountTier: { a: ' high ', missing: 'bad', d: 'reserve' }
    },
    unknown: { tiers: [{ id: 'x', name: 'Unknown provider', reserve: false }] }
  })
  const config = {
    tiers: [
      { id: 'high', name: 'Priority', reserve: false },
      { id: 'reserve', name: 'Reserve', reserve: true }
    ],
    accountTier: { a: 'high', d: 'reserve' }
  }
  expect(normalized).toEqual({ codex: config })
  expect(
    calculateAccountTierBurn(
      normalized.codex!,
      [
        { id: 'a', reading: reading(50), paused: false },
        { id: 'b', reading: reading(100, NOW), paused: false },
        { id: 'c', reading: reading(100), paused: false },
        { id: 'd', reading: reading(60), paused: false },
        { id: 'e', reading: reading(30), paused: true },
        { id: 'f', reading: reading(0), paused: false, cooldownUntil: NOW + 1000 }
      ],
      'd',
      NOW
    )
  ).toEqual([
    {
      tier: config.tiers[0],
      accountIds: ['a', 'b', 'c', 'e', 'f'],
      total: 5,
      usable: 2,
      weeklyUsedPercent: 25,
      nextResetAt: NOW + 1000,
      orderBreach: false
    },
    {
      tier: config.tiers[1],
      accountIds: ['d'],
      total: 1,
      usable: 1,
      weeklyUsedPercent: 60,
      nextResetAt,
      orderBreach: true
    }
  ])
})
