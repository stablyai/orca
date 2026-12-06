import { accountTierRank, isAccountInReserve } from './account-tier-order'
import { subscriptionSpentUntil } from './next-account-in-order'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../agent-usage/rate-limits/rate-limit-types'
import type { AccountTiers, ProviderAccountTier } from '../settings/provider-account-tiers'

export const ACCOUNT_USAGE_FRESH_MS = 30 * 60 * 1000

export function hasVerifiedAccountRoom(
  reading: ProviderRateLimits | null | undefined,
  now: number,
  modelWindow?: 'fableWeekly'
): boolean {
  if (!reading || reading.status !== 'ok' || now - reading.updatedAt > ACCOUNT_USAGE_FRESH_MS) {
    return false
  }
  if (reading.provider === 'antigravity') {
    return (
      Boolean(reading.buckets?.length) && !reading.buckets?.some((bucket) => isSpent(bucket, now))
    )
  }
  const windows = modelWindow
    ? [reading.fableWeekly]
    : [reading.session, reading.weekly, reading.monthly]
  return windows.some(Boolean) && subscriptionSpentUntil(reading, modelWindow, now) === undefined
}

function isSpent(window: RateLimitWindow, now: number): boolean {
  return window.usedPercent >= 100 && (window.resetsAt === null || window.resetsAt > now)
}

export type AccountTierUsage = {
  id: string
  reading: ProviderRateLimits | null | undefined
  paused: boolean
  cooldownUntil?: number
}

export type AccountTierBurn = {
  tier: ProviderAccountTier | null
  accountIds: string[]
  total: number
  usable: number
  weeklyUsedPercent: number | null
  nextResetAt: number | null
  orderBreach: boolean
}

export function calculateAccountTierBurn(
  config: AccountTiers,
  accounts: readonly AccountTierUsage[],
  activeId: string | null,
  now: number
): AccountTierBurn[] {
  const activeRank = activeId === null ? -1 : accountTierRank(config, activeId)
  const activeReserve = activeId !== null && isAccountInReserve(config, activeId)
  const groups = new Map<number, AccountTierBurn>()
  const weeklyCounts = new Map<number, number>()
  let higherTierHasRoom = false
  config.tiers.forEach((tier, index) => groups.set(index, emptyBurn(tier)))
  for (const account of accounts) {
    const rank = accountTierRank(config, account.id)
    const burn = groups.get(rank) ?? emptyBurn(null)
    groups.set(rank, burn)
    burn.accountIds.push(account.id)
    burn.total++
    const reading =
      account.reading?.status === 'ok' && now - account.reading.updatedAt <= ACCOUNT_USAGE_FRESH_MS
        ? account.reading
        : null
    if (account.paused) {
      continue
    }
    const cooling = (account.cooldownUntil ?? 0) > now
    for (const reset of [
      account.cooldownUntil,
      reading?.session?.resetsAt,
      reading?.weekly?.resetsAt,
      reading?.monthly?.resetsAt,
      ...(reading?.buckets ?? []).map((bucket) => bucket.resetsAt)
    ]) {
      if (reset && reset > now && (burn.nextResetAt === null || reset < burn.nextResetAt)) {
        burn.nextResetAt = reset
      }
    }
    if (cooling || !reading || !hasVerifiedAccountRoom(reading, now)) {
      continue
    }
    burn.usable++
    if (
      activeId !== null &&
      ((!burn.tier?.reserve && activeReserve) ||
        (Boolean(burn.tier?.reserve) === activeReserve && rank < activeRank))
    ) {
      higherTierHasRoom = true
    }
    const week = reading.weekly
    if (week) {
      weeklyCounts.set(rank, (weeklyCounts.get(rank) ?? 0) + 1)
      burn.weeklyUsedPercent =
        (burn.weeklyUsedPercent ?? 0) +
        (week.resetsAt !== null && week.resetsAt <= now ? 0 : week.usedPercent)
    }
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a - b)
    .map(([rank, burn]) => ({
      ...burn,
      orderBreach: rank === activeRank && higherTierHasRoom,
      weeklyUsedPercent:
        burn.weeklyUsedPercent === null
          ? null
          : Math.round(burn.weeklyUsedPercent / (weeklyCounts.get(rank) ?? 1))
    }))
}

function emptyBurn(tier: ProviderAccountTier | null): AccountTierBurn {
  return {
    tier,
    accountIds: [],
    total: 0,
    usable: 0,
    weeklyUsedPercent: null,
    nextResetAt: null,
    orderBreach: false
  }
}
