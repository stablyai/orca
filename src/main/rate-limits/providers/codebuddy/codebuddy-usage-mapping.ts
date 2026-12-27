import type {
  ExtraUsageBalance,
  ProviderRateLimits,
  UsageRateLimitMetadata
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { isPlainRecord } from '#shared/validation/plain-record'
import { parseUsageNumber } from '../usage-number'

/** Backend sends decimal strings ("779.21000055"); 4 decimals absorbs their float noise. */
function roundCredits(value: number): number {
  return Math.round(value * 10_000) / 10_000
}

/** Negative or unparseable amounts mean "not reported", not a negative balance. */
function amount(value: unknown): number {
  const parsed = parseUsageNumber(value)
  return parsed !== null && parsed > 0 ? parsed : 0
}

export type CodebuddyEnvelope =
  | { kind: 'ok'; data: Record<string, unknown> }
  | { kind: 'rejected'; code: number; message: string }
  | { kind: 'unparseable' }

/** Splits `{code, msg, data}`; a numeric (or numeric-string) `code !== 0` is a business rejection carrying the backend message. */
export function parseCodebuddyEnvelope(payload: unknown): CodebuddyEnvelope {
  if (!isPlainRecord(payload)) {
    return { kind: 'unparseable' }
  }
  // The backend also sends string codes ("5001"); defaulting them to 0 would publish their data as success.
  const rawCode = payload.code
  const code =
    typeof rawCode === 'number'
      ? rawCode
      : typeof rawCode === 'string' && rawCode.trim() !== '' && Number.isFinite(Number(rawCode))
        ? Number(rawCode)
        : 0
  if (code !== 0) {
    const raw = payload.msg ?? payload.message
    const message =
      typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, 200) : `code ${code}`
    return { kind: 'rejected', code, message }
  }
  const data = payload.data
  return isPlainRecord(data)
    ? { kind: 'ok', data }
    : {
        kind: 'rejected',
        code,
        message: 'CodeBuddy did not return usage data'
      }
}

export type CodebuddyPersonalCredits = {
  total: number
  remaining: number
  used: number
  planName: string | null
  isPaidUser: boolean
  /** False when the summary lists no capacity, so an enterprise probe is worth one more request. */
  hasCreditData: boolean
}

export function parseCodebuddyPersonalSummary(
  data: Record<string, unknown>
): CodebuddyPersonalCredits | null {
  const reported = parseUsageNumber(data.TotalCredits)
  const rollup = reported !== null && reported >= 0 ? reported : null
  const packages = Array.isArray(data.Packages) ? data.Packages : null
  if (
    rollup === null &&
    (!packages || (packages.length === 0 && data.TotalCredits !== undefined))
  ) {
    return null
  }
  let total = 0
  let remaining = 0
  let used = 0
  for (const pkg of packages ?? []) {
    const balance = isPlainRecord(pkg) ? parseUsageNumber(pkg.CycleRemainCapacity) : null
    if (rollup === null && (balance === null || balance < 0)) {
      return null
    }
    if (isPlainRecord(pkg)) {
      total += amount(pkg.CycleTotalCapacity)
      remaining += balance ?? 0
      used += amount(pkg.CycleUsedCapacity)
    }
  }
  const creditTotal = rollup ?? remaining
  const planName =
    typeof data.SubscriptionPackageName === 'string' && data.SubscriptionPackageName.trim()
      ? data.SubscriptionPackageName.trim()
      : null
  return {
    total: roundCredits(total),
    remaining: roundCredits(creditTotal),
    used: roundCredits(used),
    planName,
    isPaidUser: data.IsPaidUser === true,
    hasCreditData: packages?.length !== 0 || creditTotal > 0
  }
}

export type CodebuddyEnterpriseCredits = {
  total: number
  remaining: number
  used: number
  unlimited: boolean
  resetsAt: number | null
}

/**
 * `limitNum < 0` (or `limit_num`) means unlimited; `credit`/`used_num` is used, never remaining.
 * Requires a parseable limit and — outside the unlimited branch — a parseable used value;
 * missing, null, or invalid amounts return null so the envelope surfaces as a parse failure
 * instead of a fabricated zero balance.
 */
export function parseCodebuddyEnterpriseUsage(
  data: Record<string, unknown>
): CodebuddyEnterpriseCredits | null {
  const limit = parseUsageNumber(data.limitNum ?? data.limit_num)
  if (limit === null) {
    return null
  }
  const unlimited = limit < 0
  let used = 0
  if (unlimited) {
    // The unlimited branch alone may omit `used`: there is no finite pool to deplete.
    used = amount(data.used_num ?? data.credit)
  } else {
    const parsedUsed = parseUsageNumber(data.used_num ?? data.credit)
    if (parsedUsed === null) {
      return null
    }
    used = parsedUsed
  }
  const cycleEnd =
    typeof data.cycleEndTime === 'string'
      ? Date.parse(data.cycleEndTime.replace(' ', 'T'))
      : Number.NaN
  return {
    total: roundCredits(unlimited ? 0 : limit),
    remaining: unlimited ? 0 : roundCredits(Math.max(0, limit - used)),
    used: roundCredits(used),
    unlimited,
    resetsAt: Number.isNaN(cycleEnd) ? null : cycleEnd
  }
}

export function codebuddyReading(
  status: ProviderRateLimits['status'],
  error: string | null,
  usageMetadata?: UsageRateLimitMetadata
): ProviderRateLimits {
  return {
    provider: 'codebuddy',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error,
    status,
    ...(usageMetadata ? { usageMetadata } : {})
  }
}

export function codebuddyCreditsBalance(
  balance: number,
  unlimited: boolean,
  resetsAt: number | null
): ExtraUsageBalance {
  return {
    unit: 'credits',
    balance: Math.max(0, balance),
    unlimited,
    enabled: true,
    disabledReason: null,
    resetsAt
  }
}

export function mapCodebuddyPersonalReading(
  credits: CodebuddyPersonalCredits,
  usageMetadata?: UsageRateLimitMetadata
): ProviderRateLimits {
  return {
    ...codebuddyReading('ok', null, usageMetadata),
    extraUsage: codebuddyCreditsBalance(credits.remaining, false, null)
  }
}

export function mapCodebuddyEnterpriseReading(
  credits: CodebuddyEnterpriseCredits,
  usageMetadata?: UsageRateLimitMetadata
): ProviderRateLimits {
  return {
    ...codebuddyReading('ok', null, usageMetadata),
    extraUsage: codebuddyCreditsBalance(credits.remaining, credits.unlimited, credits.resetsAt)
  }
}
