import { selectAntigravitySummaryBuckets } from '#shared/agent-usage/rate-limits/antigravity-usage-buckets'
import type { AgentSessionUsageLimitWindow } from '#shared/agent-session/failures/agent-session-usage-limit'
import type {
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { deriveMostConstrainedWindow } from '../../rate-limits/rate-limit-bucket-summary'
import type { AgyQuotaGroup } from './agy-quota-group'

const SESSION_WINDOW_MINUTES = 300
const WEEKLY_WINDOW_MINUTES = 10_080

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

function targetWindowForHit(
  base: ProviderRateLimits | null,
  hit: AntigravityOutgoingQuotaHit
): number | null {
  if (hit.window === 'weekly' || hit.window === 'weeklyModel') {
    return WEEKLY_WINDOW_MINUTES
  }
  if (hit.window === 'session') {
    return SESSION_WINDOW_MINUTES
  }
  const reset = hit.explicitResetsAt
  if (base?.status !== 'ok' || reset === null || reset <= hit.at) {
    return null
  }
  // agy reports a whole-second countdown, while the cached reset is an absolute timestamp.
  const matches = base.buckets?.filter(
    (bucket) =>
      bucketBelongsToGroup(bucket, hit.group) &&
      bucket.resetsAt !== null &&
      bucket.resetsAt > hit.at &&
      Math.abs(bucket.resetsAt - reset) < 1_000
  )
  if (matches?.length !== 1) {
    return null
  }
  const minutes = matches[0].windowMinutes
  return minutes === SESSION_WINDOW_MINUTES || minutes === WEEKLY_WINDOW_MINUTES ? minutes : null
}

// Keep the observation time so a refusal cannot clear a sibling pool's cooldown.
function applyAntigravityQuotaLimitHit(
  base: ProviderRateLimits | null,
  hit: AntigravityOutgoingQuotaHit,
  targetWindowMinutes: number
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
  const targetId =
    targetWindowMinutes === SESSION_WINDOW_MINUTES ? `${prefix}-5h` : `${prefix}-weekly`

  // A weekly reset can be just minutes from a 5h reset.
  const matchedIndex = groupIndices.find((index) => {
    const bucket = existingBuckets[index]
    return bucket.id === targetId || bucket.windowMinutes === targetWindowMinutes
  })

  const nextBuckets = existingBuckets.map((bucket) => ({ ...bucket }))
  if (matchedIndex !== undefined) {
    const existing = nextBuckets[matchedIndex]
    const resetsAt =
      hit.explicitResetsAt ??
      (existing.resetsAt !== null && existing.resetsAt > hit.at
        ? existing.resetsAt
        : hit.fallbackResetsAt)
    nextBuckets[matchedIndex] = {
      ...existing,
      usedPercent: 100,
      resetsAt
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
    deriveMostConstrainedWindow(
      summary.filter((b) => b.windowMinutes === SESSION_WINDOW_MINUTES)
    ) ?? (base?.status === 'ok' ? base.session : null)
  const weekly =
    deriveMostConstrainedWindow(summary.filter((b) => b.windowMinutes === WEEKLY_WINDOW_MINUTES)) ??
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

// As with cooldowns, a reported reset outranks every estimate for the same window.
export function applyAntigravityQuotaLimitHits(
  base: ProviderRateLimits | null,
  hits: readonly AntigravityOutgoingQuotaHit[]
): ProviderRateLimits | null {
  const baseUpdatedAt = base?.status === 'ok' ? base.updatedAt : null
  const byWindow = new Map<string, { hit: AntigravityOutgoingQuotaHit; minutes: number }>()
  for (const hit of hits) {
    if (baseUpdatedAt !== null && baseUpdatedAt >= hit.at) {
      continue
    }
    // Resolve against the original snapshot before combining concurrent refusals.
    const minutes = targetWindowForHit(base, hit)
    if (minutes === null) {
      continue
    }
    const key = `${hit.group}:${minutes}`
    const previous = byWindow.get(key)?.hit
    if (
      !previous ||
      (hit.explicitResetsAt ?? 0) > (previous.explicitResetsAt ?? 0) ||
      (hit.explicitResetsAt === previous.explicitResetsAt && hit.at > previous.at)
    ) {
      byWindow.set(key, { hit, minutes })
    }
  }
  let projected: ProviderRateLimits | null = null
  for (const { hit, minutes } of byWindow.values()) {
    projected = applyAntigravityQuotaLimitHit(projected ?? base, hit, minutes)
  }
  return projected
}
