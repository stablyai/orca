import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { parseUsageNumber } from '../usage-number'

/** The MiMo console API base; every endpoint path hangs off it. */
export const XIAOMI_MIMO_API_BASE = 'https://mimo.mi.com/platform/api/v1/'
export const XIAOMI_MIMO_USAGE_PATH = 'tokenPlan/usage'
export const XIAOMI_MIMO_DETAIL_PATH = 'tokenPlan/detail'

/** The month bucket drives the session bar; a month is the longest window it reports. */
export const XIAOMI_MIMO_SESSION_WINDOW_MINUTES = 43_200
/** The plan bucket drives the plan bar; its reset timestamp carries the real period end. */
export const XIAOMI_MIMO_PLAN_WINDOW_MINUTES = 10_080

/** Item names the console reports inside tokenPlan/usage. */
export const XIAOMI_MIMO_MONTH_ITEM_NAME = 'month_total_token'
export const XIAOMI_MIMO_PLAN_ITEM_NAME = 'plan_total_token'

export type XiaomiMimoUsageItem = {
  name?: unknown
  used?: unknown
  limit?: unknown
  percent?: unknown
}

export type XiaomiMimoUsageBucket = {
  percent?: unknown
  items?: unknown
}

export type XiaomiMimoUsagePayload = {
  code?: unknown
  message?: unknown
  msg?: unknown
  data?: {
    monthUsage?: XiaomiMimoUsageBucket
    usage?: XiaomiMimoUsageBucket
  }
}

export type XiaomiMimoDetailPayload = {
  code?: unknown
  message?: unknown
  msg?: unknown
  data?: {
    planCode?: unknown
    planName?: unknown
    currentPeriodEnd?: unknown
    expired?: unknown
    enableAutoRenew?: unknown
  }
}

export function makeXiaomiMimoUnavailable(error: string): ProviderRateLimits {
  return {
    provider: 'xiaomi-mimo',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error,
    status: 'unavailable',
    usageMetadata: { failureKind: 'missing-credentials', source: 'web' }
  }
}

export function makeXiaomiMimoError(
  error: string,
  failureKind: NonNullable<ProviderRateLimits['usageMetadata']>['failureKind'],
  // Localize credential-expiry guidance by source; raw errors remain English for logs.
  credentialSource?: 'api-key' | 'session-cookie'
): ProviderRateLimits {
  return {
    provider: 'xiaomi-mimo',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error,
    status: 'error',
    usageMetadata: { failureKind, source: 'web', ...(credentialSource ? { credentialSource } : {}) }
  }
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)))
}

/** The API reports a 0-1 fraction; a value above 1 is already a percentage. */
export function parseXiaomiMimoPercent(value: unknown): number | null {
  const parsed = parseUsageNumber(typeof value === 'string' ? value.trim() : value)
  if (parsed === null || parsed < 0) {
    return null
  }
  return clampPercent(parsed <= 1 ? parsed * 100 : parsed)
}

/** The used/limit counts are authoritative when both are reported. */
export function resolveXiaomiMimoUsedFromCounts(item: XiaomiMimoUsageItem | null): number | null {
  const used = parseUsageNumber(item?.used)
  const limit = parseUsageNumber(item?.limit)
  if (used === null || limit === null || limit <= 0 || used < 0) {
    return null
  }
  return clampPercent((used / limit) * 100)
}

/** Bucket percent first, then the item's own percent, then the reported counts. */
export function resolveXiaomiMimoUsedPercent(
  bucketPercent: unknown,
  item: XiaomiMimoUsageItem | null
): number | null {
  return (
    parseXiaomiMimoPercent(bucketPercent) ??
    parseXiaomiMimoPercent(item?.percent) ??
    resolveXiaomiMimoUsedFromCounts(item)
  )
}

export function findXiaomiMimoUsageItem(
  bucket: XiaomiMimoUsageBucket | undefined,
  name: string
): XiaomiMimoUsageItem | null {
  const items = Array.isArray(bucket?.items) ? bucket.items : []
  for (const entry of items) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      continue
    }
    const item = entry as XiaomiMimoUsageItem
    if (item.name === name) {
      return item
    }
  }
  return null
}

/** The session bar shows the month's token spend. */
export function parseXiaomiMimoSessionWindow(
  payload: XiaomiMimoUsagePayload | null
): RateLimitWindow | null {
  const bucket = payload?.data?.monthUsage
  if (!bucket) {
    return null
  }
  const item = findXiaomiMimoUsageItem(bucket, XIAOMI_MIMO_MONTH_ITEM_NAME)
  const usedPercent = resolveXiaomiMimoUsedPercent(bucket.percent, item)
  if (usedPercent === null) {
    return null
  }
  return {
    usedPercent,
    windowMinutes: XIAOMI_MIMO_SESSION_WINDOW_MINUTES,
    resetsAt: null,
    resetDescription: null
  }
}

/** The plan bar shows the whole token plan and resets when the current period ends. */
export function parseXiaomiMimoPlanWindow(
  payload: XiaomiMimoUsagePayload | null,
  detail: XiaomiMimoDetailPayload | null
): RateLimitWindow | null {
  const bucket = payload?.data?.usage
  if (!bucket) {
    return null
  }
  const item = findXiaomiMimoUsageItem(bucket, XIAOMI_MIMO_PLAN_ITEM_NAME)
  // The plan bucket also lists compensation tokens, so only the plan item's own numbers count.
  const usedPercent = resolveXiaomiMimoUsedPercent(item?.percent, item)
  if (usedPercent === null) {
    return null
  }
  return {
    usedPercent,
    windowMinutes: XIAOMI_MIMO_PLAN_WINDOW_MINUTES,
    resetsAt: parseXiaomiMimoPeriodEnd(detail),
    resetDescription: null
  }
}

/** The console reports "YYYY-MM-DD HH:mm:ss" in UTC for the current plan period end. */
export function parseXiaomiMimoPeriodEnd(detail: XiaomiMimoDetailPayload | null): number | null {
  const raw = detail?.data?.currentPeriodEnd
  if (typeof raw !== 'string') {
    return null
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    return null
  }
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed
  const parsed = Date.parse(normalized)
  return Number.isFinite(parsed) ? parsed : null
}
