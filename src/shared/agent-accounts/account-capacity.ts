import {
  ModelRoutingPolicySchema,
  ModelRoutingDecisionsSchema,
  DEFAULT_MODEL_ROUTING_POLICY
} from './model-routing-policy'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import * as z from 'zod'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../agent-usage/rate-limits/rate-limit-types'

const Percent = lazyZodSchema(() => z.number().finite().min(0).max(100))
export const AccountWindowBudgetSchema = lazyZodSchema(() =>
  z
    .object({
      minimumPercent: Percent,
      otherUsePerDayPercent: Percent,
      inFlightPercent: Percent,
      temporary: z.object({ percent: Percent, until: z.number().finite().positive() }).optional()
    })
    .strict()
)
export const AccountBudgetSchema = lazyZodSchema(() =>
  z
    .object({
      windows: z
        .object({
          session: AccountWindowBudgetSchema.optional(),
          weekly: AccountWindowBudgetSchema.optional(),
          monthly: AccountWindowBudgetSchema.optional(),
          fableWeekly: AccountWindowBudgetSchema.optional()
        })
        .strict()
    })
    .strict()
)
export const AccountBudgetsSchema = lazyZodSchema(() =>
  z
    .object({
      claude: z.record(z.string().min(1).max(256), AccountBudgetSchema).optional(),
      codex: z.record(z.string().min(1).max(256), AccountBudgetSchema).optional()
    })
    .strict()
)

export type AccountBudget = z.infer<typeof AccountBudgetSchema>
export type AccountBudgets = z.infer<typeof AccountBudgetsSchema>
export const ACCOUNT_CAPACITY_SETTING_SHAPE = {
  accountBudgets: AccountBudgetsSchema,
  modelRoutingPolicy: ModelRoutingPolicySchema,
  modelRoutingDecisions: ModelRoutingDecisionsSchema,
  accountCapacityRouting: lazyZodSchema(() => z.boolean()),
  accountCapacityGemini: lazyZodSchema(() => z.boolean())
}
export const ACCOUNT_CAPACITY_SETTING_DEFAULTS = {
  accountBudgets: {},
  modelRoutingPolicy: DEFAULT_MODEL_ROUTING_POLICY,
  modelRoutingDecisions: [],
  accountCapacityRouting: false,
  accountCapacityGemini: false
}
export type AccountWindowBudget = z.infer<typeof AccountWindowBudgetSchema>
export type CapacityWindow = keyof AccountBudget['windows']
export const CAPACITY_WINDOWS = ['session', 'weekly', 'monthly', 'fableWeekly'] as const
export const CAPACITY_READING_MAX_AGE_MS = 5 * 60 * 1000

export type WindowCapacity = {
  window: CapacityWindow
  remainingPercent: number
  reservedPercent: number
  inFlightPercent: number
  availablePercent: number
  resetsAt: number | null
}
export type AccountCapacity = {
  status: 'available' | 'reserved' | 'exhausted' | 'unknown'
  windows: WindowCapacity[]
  limitingWindow?: CapacityWindow
  reason?: 'missing-reading' | 'stale-reading' | 'missing-window' | 'unknown-reset'
}

export function hasAccountReserve(budget: AccountBudget | undefined, now: number): boolean {
  return Object.values(budget?.windows ?? {}).some(
    (window) =>
      window.minimumPercent > 0 ||
      window.otherUsePerDayPercent > 0 ||
      window.inFlightPercent > 0 ||
      (window.temporary !== undefined &&
        window.temporary.until > now &&
        window.temporary.percent > 0)
  )
}

function capacityForWindow(
  name: CapacityWindow,
  window: RateLimitWindow,
  budget: AccountWindowBudget | undefined,
  now: number
): WindowCapacity | null {
  const reset = window.resetsAt
  if (
    !Number.isFinite(window.usedPercent) ||
    window.usedPercent < 0 ||
    (reset !== null && (!Number.isFinite(reset) || reset <= now))
  ) {
    return null
  }
  if (budget?.otherUsePerDayPercent && reset === null) {
    return null
  }
  const days = reset === null ? 0 : Math.max(0, reset - now) / 86_400_000
  const temporary = budget?.temporary
  const reservedPercent = Math.min(
    100,
    (budget?.minimumPercent ?? 0) +
      (budget?.otherUsePerDayPercent ?? 0) * days +
      (temporary && temporary.until > now ? temporary.percent : 0)
  )
  const remainingPercent = Math.max(0, 100 - window.usedPercent)
  const inFlightPercent = budget?.inFlightPercent ?? 0
  return {
    window: name,
    remainingPercent,
    reservedPercent,
    inFlightPercent,
    availablePercent: Math.max(0, remainingPercent - reservedPercent - inFlightPercent),
    resetsAt: reset
  }
}

export function accountCapacity(
  reading: ProviderRateLimits | null | undefined,
  budget: AccountBudget | undefined,
  now: number,
  modelWindow?: 'fableWeekly'
): AccountCapacity {
  if (
    !reading ||
    reading.status !== 'ok' ||
    reading.usageMetadata?.unverifiableOwner ||
    reading.usageMetadata?.apiKeyBilling
  ) {
    return { status: 'unknown', windows: [], reason: 'missing-reading' }
  }
  if (
    !Number.isFinite(reading.updatedAt) ||
    reading.updatedAt > now ||
    now - reading.updatedAt > CAPACITY_READING_MAX_AGE_MS
  ) {
    return { status: 'unknown', windows: [], reason: 'stale-reading' }
  }
  const windows: WindowCapacity[] = []
  for (const name of CAPACITY_WINDOWS) {
    if (name === 'fableWeekly' && modelWindow !== name) {
      continue
    }
    const window = reading[name]
    const policy = budget?.windows[name]
    if (!window) {
      if (policy) {
        return { status: 'unknown', windows, reason: 'missing-window' }
      }
      continue
    }
    const capacity = capacityForWindow(name, window, policy, now)
    if (!capacity) {
      return { status: 'unknown', windows, reason: 'unknown-reset' }
    }
    windows.push(capacity)
  }
  if (!windows.length) {
    return { status: 'unknown', windows, reason: 'missing-window' }
  }
  const limiting = windows.reduce((a, b) => (b.availablePercent < a.availablePercent ? b : a))
  return {
    status: windows.some((w) => w.remainingPercent <= 0)
      ? 'exhausted'
      : limiting.availablePercent <= 0
        ? 'reserved'
        : 'available',
    windows,
    limitingWindow: limiting.window
  }
}
