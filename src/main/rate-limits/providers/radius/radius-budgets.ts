import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type {
  RateLimitBucket,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { parseUsageNumber } from '../usage-number'

const BUDGET_PERIODS = ['five_hours', 'day', 'week', 'month'] as const

type RadiusBudgetPeriod = (typeof BUDGET_PERIODS)[number]

/** Gateway budget periods in minutes, so each limit lands in an existing window label (5h, day, wk, Monthly). */
const BUDGET_PERIOD_MINUTES: Record<RadiusBudgetPeriod, number> = {
  five_hours: 300,
  day: 1_440,
  week: 10_080,
  month: 43_200
}

/** An organization can define many budgets; keep the meter to the tightest windows. */
const MAX_BUDGET_BUCKETS = 6

export type RadiusBudgetWindows = {
  monthly: RateLimitWindow | null
  buckets: RateLimitBucket[]
}

/** A member and an owner read the same payload; a refused or empty budget list simply keeps the balance. */
export const NO_RADIUS_BUDGET_WINDOWS: RadiusBudgetWindows = {
  monthly: null,
  buckets: []
}

const RadiusBudgetLimitSchema = lazyZodSchema(() =>
  z.object({
    // Why lenient: a period this build does not know must skip its own limit, not the whole organization.
    period: z.enum(BUDGET_PERIODS).optional().catch(undefined),
    perMember: z.unknown().optional(),
    shared: z.unknown().optional()
  })
)

const RadiusBudgetsUsageSchema = lazyZodSchema(() =>
  z.object({
    currency: z.string().trim().min(1).max(8),
    overview: z.object({
      budgets: z.array(
        z.object({
          budget: z.object({
            id: z.string().trim().min(1).max(128).optional().catch(undefined),
            name: z.string().trim().max(120).optional().catch(undefined),
            enabled: z.boolean().optional().catch(undefined),
            group: z.object({ id: z.string().max(128).optional() }).nullish().catch(null)
          }),
          limits: z.array(z.unknown()).optional().catch(undefined)
        })
      )
    })
  })
)

type BudgetAmount = {
  limit: number
  used: number
  resetsAt: number | null
  kind: string | null
}

/** Budget resets are ISO timestamps; an unreadable reset keeps the meter and only drops its countdown. */
export function parseRadiusBudgetResetAt(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) {
    return null
  }
  const at = Date.parse(value)
  return Number.isFinite(at) ? at : null
}

function readBudgetAmount(raw: unknown): BudgetAmount | null {
  if (typeof raw !== 'object' || raw === null) {
    return null
  }
  const record = raw as Record<string, unknown>
  const limit = parseUsageNumber(record.limit)
  const used = parseUsageNumber(record.used)
  // Why: a missing or zero limit is not a capped window, so it cannot become a percentage meter.
  if (limit === null || limit <= 0 || used === null || used < 0) {
    return null
  }
  return {
    limit,
    used,
    resetsAt: parseRadiusBudgetResetAt(record.resetAt),
    kind: typeof record.kind === 'string' ? record.kind : null
  }
}

/** Own per-member usage first, then the enforced shared pool, and a manager's audience average last. */
function applicableBudgetAmount(
  limit: z.infer<typeof RadiusBudgetLimitSchema>
): BudgetAmount | null {
  const perMember = readBudgetAmount(limit.perMember)
  if (perMember && perMember.kind !== 'average') {
    return perMember
  }
  return readBudgetAmount(limit.shared) ?? perMember
}

function windowFromAmount(amount: BudgetAmount, period: RadiusBudgetPeriod): RateLimitWindow {
  return {
    usedPercent: Math.min(100, (amount.used / amount.limit) * 100),
    windowMinutes: BUDGET_PERIOD_MINUTES[period],
    resetsAt: amount.resetsAt,
    resetDescription: null
  }
}

type BudgetCandidate = {
  id: string
  name: string
  orgWide: boolean
  period: RadiusBudgetPeriod
  window: RateLimitWindow
}

/** Maps budget limits to the monthly window and named buckets; unreadable limits are skipped, never thrown. */
export function radiusBudgetWindowsFromUsage(payload: unknown): RadiusBudgetWindows {
  const parsed = RadiusBudgetsUsageSchema.safeParse(payload)
  if (!parsed.success) {
    return { ...NO_RADIUS_BUDGET_WINDOWS, buckets: [] }
  }
  const candidates: BudgetCandidate[] = []
  parsed.data.overview.budgets.forEach((row, index) => {
    if (row.budget.enabled === false) {
      return
    }
    const name = row.budget.name?.trim() || 'Radius budget'
    const id = row.budget.id ?? `budget-${index}`
    for (const raw of row.limits ?? []) {
      const limit = RadiusBudgetLimitSchema.safeParse(raw)
      if (!limit.success || limit.data.period === undefined) {
        continue
      }
      const amount = applicableBudgetAmount(limit.data)
      if (!amount) {
        continue
      }
      candidates.push({
        id: `${id}:${limit.data.period}`,
        name,
        orgWide: !row.budget.group,
        period: limit.data.period,
        window: windowFromAmount(amount, limit.data.period)
      })
    }
  })
  const monthWindows = candidates
    .filter((candidate) => candidate.period === 'month')
    .sort((a, b) => Number(b.orgWide) - Number(a.orgWide))
  const monthlyCandidate = monthWindows[0] ?? null
  const buckets = candidates
    .filter((candidate) => candidate !== monthlyCandidate)
    .sort((a, b) => a.window.windowMinutes - b.window.windowMinutes)
    .slice(0, MAX_BUDGET_BUCKETS)
    .map((candidate) => ({
      ...candidate.window,
      id: candidate.id,
      name: candidate.name,
      group: candidate.name
    }))
  return { monthly: monthlyCandidate?.window ?? null, buckets }
}
