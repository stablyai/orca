import { selectAntigravitySummaryBuckets } from '#shared/agent-usage/rate-limits/antigravity-usage-buckets'
import type { AgentSessionUsageLimitWindow } from '#shared/agent-session/failures/agent-session-usage-limit'
import type {
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { AgyQuotaGroup } from './agy-quota-group'

const SESSION_WINDOW_MINUTES = 300
const WEEKLY_WINDOW_MINUTES = 10_080
const SESSION_HORIZON_MS = 6 * 60 * 60 * 1000

export type AntigravityOutgoingQuotaHit = {
  group: Exclude<AgyQuotaGroup, 'all'>
  /** Explicit window classified from the quota refusal, when known. */
  window?: Exclude<AgentSessionUsageLimitWindow, 'credits'>
  /** Explicit reset time reported by the quota refusal, or null when only an estimate exists. */
  explicitResetsAt: number | null
  /** Fallback reset timestamp used when neither the refusal nor an existing bucket provides one. */
  fallbackResetsAt: number
  /** Timestamp when the quota refusal occurred. */
  at: number
}

const GROUP_META: Record<
  AntigravityOutgoingQuotaHit['group'],
  { prefix: string; groupName: string }
> = {
  gemini: { prefix: 'gemini', groupName: 'Gemini Models' },
  '3p': { prefix: '3p', groupName: 'Claude and GPT models' }
}

function bucketBelongsToGroup(
  bucket: RateLimitBucket,
  group: AntigravityOutgoingQuotaHit['group']
): boolean {
  const { prefix } = GROUP_META[group]
  if (bucket.id) {
    const id = bucket.id.toLowerCase()
    return id.startsWith(`${prefix}-`) || id === prefix
  }
  const isGemini = /^gemini\b/i.test(bucket.group ?? bucket.name)
  return group === 'gemini' ? isGemini : !isGemini
}

function mostConstrained(buckets: readonly RateLimitBucket[]): RateLimitWindow | null {
  if (buckets.length === 0) {
    return null
  }
  const worst = buckets.reduce((best, bucket) =>
    bucket.usedPercent > best.usedPercent ? bucket : best
  )
  return {
    usedPercent: worst.usedPercent,
    windowMinutes: worst.windowMinutes,
    resetsAt: worst.resetsAt,
    resetDescription: worst.resetDescription
  }
}

function sameWindow(
  left: RateLimitWindow | null | undefined,
  right: RateLimitWindow | null | undefined
): boolean {
  if (left === right) {
    return true
  }
  if (!left || !right) {
    return false
  }
  return (
    left.usedPercent === right.usedPercent &&
    left.windowMinutes === right.windowMinutes &&
    left.resetsAt === right.resetsAt
  )
}

export function sameAntigravityRateLimits(
  left: ProviderRateLimits | null | undefined,
  right: ProviderRateLimits | null | undefined
): boolean {
  if (left === right) {
    return true
  }
  if (!left || !right) {
    return false
  }
  if (
    left.updatedAt !== right.updatedAt ||
    left.status !== right.status ||
    !sameWindow(left.session, right.session) ||
    !sameWindow(left.weekly, right.weekly)
  ) {
    return false
  }
  const leftBuckets = left.buckets ?? []
  const rightBuckets = right.buckets ?? []
  if (leftBuckets.length !== rightBuckets.length) {
    return false
  }
  return leftBuckets.every(
    (bucket, index) =>
      bucket.id === rightBuckets[index].id && sameWindow(bucket, rightBuckets[index])
  )
}

function targetWindowForHit(hit: AntigravityOutgoingQuotaHit): number {
  if (hit.window === 'weekly' || hit.window === 'weeklyModel') {
    return WEEKLY_WINDOW_MINUTES
  }
  if (hit.window === 'session') {
    return SESSION_WINDOW_MINUTES
  }
  const targetResetsAt = hit.explicitResetsAt ?? hit.fallbackResetsAt
  return targetResetsAt - hit.at <= SESSION_HORIZON_MS
    ? SESSION_WINDOW_MINUTES
    : WEEKLY_WINDOW_MINUTES
}

/**
 * Projects a confirmed Antigravity quota refusal onto the displaced account's stored reading so
 * it reflects 100% on the exhausted window immediately rather than staying frozen at a stale
 * pre-limit snapshot (e.g. 98%) while inactive probes are deferred or skipped.
 *
 * Preserves `base.updatedAt` whenever a prior reading exists so untouched sibling pools never
 * appear freshly re-read and cannot clear active cooldowns on other quota groups.
 */
export function applyAntigravityQuotaLimitHit(
  base: ProviderRateLimits | null,
  hit: AntigravityOutgoingQuotaHit
): ProviderRateLimits {
  const { prefix, groupName } = GROUP_META[hit.group]
  const existingBuckets = base?.status === 'ok' && base.buckets ? base.buckets : []
  const groupIndices: number[] = []
  for (let i = 0; i < existingBuckets.length; i += 1) {
    if (bucketBelongsToGroup(existingBuckets[i], hit.group)) {
      groupIndices.push(i)
    }
  }

  const targetResetsAt = hit.explicitResetsAt ?? hit.fallbackResetsAt
  const targetWindowMinutes = targetWindowForHit(hit)
  const targetId =
    targetWindowMinutes === SESSION_WINDOW_MINUTES ? `${prefix}-5h` : `${prefix}-weekly`

  // Strictly match the target window (5h vs weekly) so a 5h refusal never clobbers a weekly-only
  // bucket with a nearby reset and joined refusals are order-independent even on an empty cache.
  const matchedIndex = groupIndices.find((index) => {
    const bucket = existingBuckets[index]
    return bucket.id === targetId || bucket.windowMinutes === targetWindowMinutes
  })

  const nextBuckets = existingBuckets.map((bucket) => ({ ...bucket }))
  if (matchedIndex !== undefined) {
    const existing = nextBuckets[matchedIndex]
    const baseReset =
      hit.explicitResetsAt ??
      (existing.resetsAt !== null && existing.resetsAt > hit.at
        ? existing.resetsAt
        : hit.fallbackResetsAt)
    const resolvedReset =
      existing.usedPercent >= 100 && existing.resetsAt !== null && existing.resetsAt > hit.at
        ? Math.max(existing.resetsAt, baseReset)
        : baseReset
    nextBuckets[matchedIndex] = {
      ...existing,
      usedPercent: 100,
      resetsAt: resolvedReset
    }
  } else {
    const isSession = targetWindowMinutes === SESSION_WINDOW_MINUTES
    const windowName = isSession ? 'Five Hour Limit Remaining' : 'Weekly Limit Remaining'
    const shortLabel = isSession ? 'Five Hour' : 'Weekly'
    nextBuckets.push({
      id: targetId,
      name: groupIndices.length > 0 ? `${groupName} · ${shortLabel}` : groupName,
      group: groupName,
      windowName,
      usedPercent: 100,
      windowMinutes: targetWindowMinutes,
      resetsAt: targetResetsAt,
      resetDescription: null
    })
  }

  const summary = selectAntigravitySummaryBuckets(nextBuckets)
  const session =
    mostConstrained(summary.filter((b) => b.windowMinutes === SESSION_WINDOW_MINUTES)) ??
    (base?.status === 'ok' ? base.session : null)
  const weekly =
    mostConstrained(summary.filter((b) => b.windowMinutes === WEEKLY_WINDOW_MINUTES)) ??
    (base?.status === 'ok' ? base.weekly : null)

  return {
    provider: 'antigravity',
    session,
    weekly,
    buckets: nextBuckets,
    updatedAt: base?.status === 'ok' ? base.updatedAt : hit.at,
    error: null,
    status: 'ok',
    usageMetadata: {
      ...(base?.status === 'ok' ? base.usageMetadata : undefined),
      projectedQuotaHit: true
    }
  }
}

/** Applies all quota refusals that are newer than `base` in order, returning null when none apply. */
export function applyAntigravityQuotaLimitHits(
  base: ProviderRateLimits | null,
  hits: readonly AntigravityOutgoingQuotaHit[]
): ProviderRateLimits | null {
  const baseUpdatedAt = base?.status === 'ok' ? base.updatedAt : null
  let current = base
  let applied = false
  for (const hit of hits) {
    if (baseUpdatedAt !== null && baseUpdatedAt >= hit.at) {
      continue
    }
    current = applyAntigravityQuotaLimitHit(current, hit)
    applied = true
  }
  return applied ? current : null
}
