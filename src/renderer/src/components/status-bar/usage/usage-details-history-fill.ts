import type { Translate } from '@/i18n/use-translate'
import type {
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  extractUsageReadingWindows,
  normalizeUsageReadingAccountKey,
  parseUsageReadingSeriesKey,
  sanitizeUsageReadingKeySegment,
  type UsageReadingsSnapshot
} from '#shared/agent-usage/rate-limits/usage-readings-types'
import type { DashboardLimits, UsageDetailsAccountRow } from './usage-details-model'
import { getUsageRosterRowState } from './usage-roster-row-state'

/** When history stands in for a finished failed read, keep the live reason (e.g. "Updates when Claude runs"). */
export function withFallbackReason(
  row: UsageDetailsAccountRow,
  liveLimits: ProviderRateLimits | null,
  limits: ProviderRateLimits | null,
  fetching: boolean,
  t: Translate
): UsageDetailsAccountRow {
  // Why: a refetch keeps the previous failed result, which no longer explains the row.
  if (fetching || !liveLimits || limits === liveLimits) {
    return row
  }
  if (liveLimits.status !== 'error' && liveLimits.status !== 'unavailable') {
    return row
  }
  const reason = getUsageRosterRowState(liveLimits, false, t).statusLabel
  return reason ? { ...row, staleReason: reason } : row
}

export function hasReadableWindows(limits: ProviderRateLimits | null): boolean {
  if (!limits) {
    return false
  }
  return Boolean(
    limits.session ||
    limits.weekly ||
    limits.fableWeekly ||
    limits.monthly ||
    (limits.buckets && limits.buckets.length > 0)
  )
}

export function liveBucketsById(
  sources: readonly (ProviderRateLimits | null | undefined)[]
): Map<string, RateLimitBucket> {
  const byId = new Map<string, RateLimitBucket>()
  for (const bucket of sources.flatMap((source) => source?.buckets ?? [])) {
    if (bucket.id && !byId.has(bucket.id)) {
      byId.set(bucket.id, bucket)
    }
  }
  return byId
}

/** History stores buckets by id only; borrow a live sibling's name and group so pools line up. */
export function withLiveBucketNames(
  limits: ProviderRateLimits | null,
  liveBuckets: ReadonlyMap<string, RateLimitBucket>
): ProviderRateLimits | null {
  if (!limits?.buckets) {
    return limits
  }
  const buckets = limits.buckets.map((bucket) => {
    const live = bucket.id ? liveBuckets.get(bucket.id) : undefined
    return live ? { ...bucket, name: live.name, group: live.group } : bucket
  })
  return { ...limits, buckets }
}

/** Numbers a machine sent before contact was lost, dated like stored ones; null once every limit has reset. */
export function datedLastSeen(
  limits: ProviderRateLimits | null | undefined,
  nowMs: number
): DashboardLimits | null {
  if (!limits || limits.updatedAt <= 0) {
    return null
  }
  const seen = withoutPassedResets(limits, nowMs)
  const keys = extractUsageReadingWindows(seen).map(({ windowKey }) => windowKey)
  return keys.length > 0
    ? { ...seen, recordedAt: new Map(keys.map((key) => [key, limits.updatedAt])) }
    : null
}

function withoutPassedResets(limits: ProviderRateLimits, nowMs: number): ProviderRateLimits {
  const keep = <W extends RateLimitWindow>(window: W | null | undefined): W | null =>
    window && (window.resetsAt === null || window.resetsAt > nowMs) ? window : null
  return {
    ...limits,
    session: keep(limits.session),
    weekly: keep(limits.weekly),
    ...(limits.fableWeekly ? { fableWeekly: keep(limits.fableWeekly) } : {}),
    ...(limits.monthly ? { monthly: keep(limits.monthly) } : {}),
    ...(limits.buckets ? { buckets: limits.buckets.filter((bucket) => keep(bucket)) } : {})
  }
}

/**
 * Rebuild the last known ProviderRateLimits for an account from the persisted readings store
 * so Usage details renders immediately without flashing "Not checked" on cold open.
 */
export function hydrateLimitsFromReadings(
  provider: ProviderRateLimits['provider'],
  accountId: string | null | undefined,
  hostId: string,
  readings: UsageReadingsSnapshot | null,
  nowMs: number
): DashboardLimits | null {
  if (!readings) {
    return null
  }
  const targetHost = sanitizeUsageReadingKeySegment(hostId)
  const targetProvider = sanitizeUsageReadingKeySegment(provider)
  const targetAccount = sanitizeUsageReadingKeySegment(
    normalizeUsageReadingAccountKey(accountId === 'system' ? null : accountId)
  )

  let session: RateLimitWindow | null = null
  let weekly: RateLimitWindow | null = null
  let fableWeekly: RateLimitWindow | null = null
  let monthly: RateLimitWindow | null = null
  const buckets: RateLimitBucket[] = []
  const recordedAt = new Map<string, number>()
  let lastPeriod: UsageDetailsAccountRow['lastPeriod']
  let latestSec = 0

  for (const [key, entry] of Object.entries(readings.series)) {
    const parsed = parseUsageReadingSeriesKey(key)
    if (
      !parsed ||
      parsed.hostId !== targetHost ||
      parsed.provider !== targetProvider ||
      parsed.accountKey !== targetAccount
    ) {
      continue
    }
    const last = entry.points.at(-1)
    if (!last) {
      continue
    }
    const [changedSec, usedPercent, resetsAtSec] = last
    const tSec = entry.readSec ?? changedSec
    // A window that has already reset no longer describes the account's usage.
    if (resetsAtSec !== null && resetsAtSec * 1000 <= nowMs) {
      if (!lastPeriod || tSec * 1000 > lastPeriod.updatedAt) {
        lastPeriod = { usedPercent, updatedAt: tSec * 1000 }
      }
      continue
    }
    recordedAt.set(parsed.windowKey, tSec * 1000)
    if (tSec > latestSec) {
      latestSec = tSec
    }
    const win: RateLimitWindow = {
      usedPercent,
      windowMinutes: entry.windowMinutes,
      resetsAt: resetsAtSec !== null ? resetsAtSec * 1000 : null,
      resetDescription: null
    }
    if (parsed.windowKey === 'session') {
      session = win
    } else if (parsed.windowKey === 'weekly') {
      weekly = win
    } else if (parsed.windowKey === 'fableWeekly') {
      fableWeekly = win
    } else if (parsed.windowKey === 'monthly') {
      monthly = win
    } else {
      buckets.push({ ...win, id: parsed.windowKey, name: parsed.windowKey })
    }
  }

  const updatedAt = latestSec * 1000 || lastPeriod?.updatedAt
  if (!updatedAt) {
    return null
  }
  return {
    provider,
    status: 'ok',
    session,
    weekly,
    ...(fableWeekly ? { fableWeekly } : {}),
    ...(monthly ? { monthly } : {}),
    ...(buckets.length > 0 ? { buckets } : {}),
    updatedAt,
    recordedAt,
    lastPeriod,
    error: null
  }
}
