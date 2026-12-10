import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type {
  ExtraUsageBalance,
  PrepaidAccountBalance
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

const FiniteNumber = lazyZodSchema(() => z.number().finite())

const OpenRouterCreditsResponseSchema = lazyZodSchema(() =>
  z.object({
    data: z.object({
      total_credits: FiniteNumber,
      total_usage: FiniteNumber
    })
  })
)

const OpenRouterEffectiveBudgetSchema = lazyZodSchema(() =>
  z.object({
    limit_usd: FiniteNumber,
    remaining_usd: FiniteNumber,
    spend_usd: FiniteNumber,
    resets_at: z.string().nullable().optional()
  })
)

const OpenRouterKeyResponseSchema = lazyZodSchema(() =>
  z.object({
    data: z.object({
      limit: FiniteNumber.nullable().optional(),
      limit_remaining: FiniteNumber.nullable().optional(),
      usage: FiniteNumber.nullable().optional(),
      is_free_tier: z.boolean().nullable().optional(),
      effective_budget: z.unknown().optional()
    })
  })
)

export type OpenRouterCreditsSummary = {
  totalCredits: number
  totalUsage: number
  remaining: number
}

export type OpenRouterKeySummary = {
  limit: number | null
  limitRemaining: number | null
  usage: number | null
  isFreeTier: boolean
  resetsAt: number | null
}

function roundUsd(amount: number): number {
  return Math.round(amount * 10_000) / 10_000
}

function parseResetMs(value: string | null | undefined): number | null {
  if (!value) {
    return null
  }
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

/** Parse OpenRouter `GET /api/v1/credits` JSON into remaining USD credits. */
export function parseOpenRouterCreditsPayload(payload: unknown): OpenRouterCreditsSummary | null {
  const parsed = OpenRouterCreditsResponseSchema.safeParse(payload)
  if (!parsed.success) {
    return null
  }
  const { total_credits: totalCredits, total_usage: totalUsage } = parsed.data.data
  return {
    totalCredits,
    totalUsage,
    remaining: roundUsd(totalCredits - totalUsage)
  }
}

/** Parse OpenRouter `GET /api/v1/key` JSON into optional key/effective budget metadata. */
export function parseOpenRouterKeyPayload(payload: unknown): OpenRouterKeySummary | null {
  const parsed = OpenRouterKeyResponseSchema.safeParse(payload)
  if (!parsed.success) {
    return null
  }
  const { data } = parsed.data
  const hasOtherKnownKeyField =
    data.limit !== undefined ||
    data.limit_remaining !== undefined ||
    data.usage !== undefined ||
    data.is_free_tier !== undefined
  const parsedBudget =
    data.effective_budget != null
      ? OpenRouterEffectiveBudgetSchema.safeParse(data.effective_budget)
      : null
  if (parsedBudget?.success) {
    const budget = parsedBudget.data
    return {
      limit: budget.limit_usd,
      limitRemaining: budget.remaining_usd,
      usage: budget.spend_usd,
      isFreeTier: data.is_free_tier === true,
      resetsAt: parseResetMs(budget.resets_at)
    }
  }
  if (!hasOtherKnownKeyField && data.effective_budget !== null) {
    return null
  }
  const limit = data.limit ?? null
  const limitRemaining =
    data.limit_remaining ??
    (limit !== null && typeof data.usage === 'number' ? roundUsd(limit - data.usage) : null)
  return {
    limit,
    limitRemaining,
    usage: data.usage ?? null,
    isFreeTier: data.is_free_tier === true,
    resetsAt: null
  }
}

/**
 * Build normalized prepaid balance (from `/credits` only) and optional key budget cap (from `/key`).
 * Never promotes a key spend cap into the account's prepaid balance.
 */
export function buildOpenRouterUsageReading(
  credits: OpenRouterCreditsSummary | null,
  keyInfo: OpenRouterKeySummary | null
): { prepaidBalance: PrepaidAccountBalance | null; extraUsage: ExtraUsageBalance | null } | null {
  let prepaidBalance: PrepaidAccountBalance | null = null
  if (credits !== null) {
    const total = roundUsd(credits.remaining)
    prepaidBalance = {
      available: credits.remaining > 0 || keyInfo?.isFreeTier === true,
      entries: [{ currencyCode: 'USD', total, granted: 0, toppedUp: Math.max(0, total) }]
    }
  }
  let extraUsage: ExtraUsageBalance | null = null
  if (keyInfo && keyInfo.limit !== null && keyInfo.limit > 0) {
    const spent =
      keyInfo.usage ??
      (keyInfo.limitRemaining !== null
        ? roundUsd(Math.max(0, keyInfo.limit - keyInfo.limitRemaining))
        : 0)
    const spentPercent = Math.min(100, Math.max(0, (spent / keyInfo.limit) * 100))
    extraUsage = {
      enabled: true,
      disabledReason: null,
      resetsAt: keyInfo.resetsAt,
      unit: 'currency',
      balance: keyInfo.limitRemaining !== null ? roundUsd(keyInfo.limitRemaining) : null,
      currencyCode: 'USD',
      spent: roundUsd(Math.max(0, spent)),
      spendLimit: roundUsd(keyInfo.limit),
      spentPercent
    }
  }
  if (!prepaidBalance && !extraUsage) {
    return null
  }
  return { prepaidBalance, extraUsage }
}
