import type {
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { WEEKLY_WINDOW_MINUTES } from '#shared/agent-usage/display/usage-provider-windows'
import { isPlainRecord } from '#shared/validation/plain-record'

// Shortened from the CLI's own "Perplexity for Engineering".
const ENGINEERING_BUCKET_NAME = 'Engineering'

function parseJsonRecord(stdout: string): Record<string, unknown> | null {
  try {
    const payload: unknown = JSON.parse(stdout.trim())
    return isPlainRecord(payload) ? payload : null
  } catch {
    return null
  }
}

function parseResetsAt(value: unknown): number | null {
  const resetsAt = typeof value === 'string' ? Date.parse(value) : Number.NaN
  return Number.isFinite(resetsAt) ? resetsAt : null
}

function parseAllowance(value: unknown, windowMinutes: number): RateLimitWindow | null {
  if (
    !isPlainRecord(value) ||
    typeof value.percent_used !== 'number' ||
    !Number.isFinite(value.percent_used)
  ) {
    return null
  }
  return {
    usedPercent: Math.min(100, Math.max(0, value.percent_used)),
    windowMinutes,
    resetsAt: parseResetsAt(value.resets_at),
    resetDescription: null
  }
}

/** Parses `perplexity computer usage --json`; null when it names no allowance Orca can draw. */
export function parsePerplexityUsageStdout(stdout: string, now: number): ProviderRateLimits | null {
  const payload = parseJsonRecord(stdout)
  if (!payload) {
    return null
  }
  const { included } = payload
  const weekly =
    isPlainRecord(included) && included.kind === 'weekly'
      ? parseAllowance(included, WEEKLY_WINDOW_MINUTES)
      : null
  // The CLI reports no period for this pool.
  const engineering = parseAllowance(payload.engineering, 0)
  const buckets: RateLimitBucket[] = engineering
    ? [{ ...engineering, name: ENGINEERING_BUCKET_NAME }]
    : []
  if (!weekly && !engineering) {
    return null
  }
  const credits = isPlainRecord(payload.balance) ? payload.balance.credits : null
  return {
    provider: 'perplexity',
    session: null,
    weekly,
    ...(buckets.length > 0 ? { buckets } : {}),
    // A spent-out balance reads below zero, which is no overage to draw on.
    ...(typeof credits === 'number' && credits > 0
      ? {
          extraUsage: {
            unit: 'credits',
            enabled: true,
            balance: credits,
            unlimited: false,
            disabledReason: null,
            resetsAt: null
          }
        }
      : {}),
    updatedAt: now,
    error: null,
    status: 'ok',
    usageMetadata: { source: 'cli', attemptedSources: ['cli'] }
  }
}

/** With --json, a signed-out CLI exits 3 and prints this code on stdout or stderr. */
export function isPerplexitySignedOut(output: string): boolean {
  return parseJsonRecord(output)?.code === 'sign_in_required'
}
