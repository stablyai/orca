import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export const MIN_REFETCH_MS = 5 * 60 * 1000

const CLAUDE_HELD_AUTH_FAILURE_KINDS: ReadonlySet<string> = new Set([
  'stale-token',
  'missing-credentials',
  'missing-scope',
  'usage-unavailable'
])

export type AutomaticReadingMark = {
  at: number
  source: { home: string; provenance: string } | undefined
}

export type FullFetchOptions = {
  force?: boolean
  scheduled?: boolean
  explicit?: boolean
  explicitTargetKey?: string
  requestedAt?: number
  requestedTargetKey?: string
}

export type QueuedFullFetch = {
  force: boolean
  scheduled?: boolean
  explicit?: boolean
  explicitTargetKey?: string
  requestedAt?: number
  requestedTargetKey?: string
}

export type QueuedGatedFetch =
  | false
  | {
      allowDisabled: boolean
      explicit?: boolean
      targetKey?: string
      requestedAt?: number
    }

export function isClaudeHeldAuthError(limits: ProviderRateLimits | null | undefined): boolean {
  return (
    limits?.status === 'error' &&
    typeof limits.usageMetadata?.failureKind === 'string' &&
    CLAUDE_HELD_AUTH_FAILURE_KINDS.has(limits.usageMetadata.failureKind)
  )
}

export function isNonRetryableScheduledFailure(
  provider: string,
  limits: ProviderRateLimits
): boolean {
  const kind = limits.usageMetadata?.failureKind
  return (
    kind === 'missing-scope' ||
    kind === 'no-subscription' ||
    kind === 'usage-unavailable' ||
    (provider === 'claude' && isClaudeHeldAuthError(limits)) ||
    (provider === 'kimi' && kind === 'delegated-refresh-required')
  )
}

export function isFreshRefetchDue(
  now: number,
  checkedAt: number | null,
  minRefetchMs: number
): boolean {
  return checkedAt === null || now < checkedAt || now - checkedAt >= minRefetchMs
}

export function isFreshClaudeFullCycle(
  options: FullFetchOptions | undefined,
  limits: ProviderRateLimits | null,
  lastCheckCompletedAt: number | null,
  now = Date.now()
): boolean {
  if (
    options?.force ||
    options?.scheduled ||
    !limits ||
    isFreshRefetchDue(now, lastCheckCompletedAt, MIN_REFETCH_MS)
  ) {
    return false
  }
  return limits.status === 'ok' || limits.status === 'unavailable' || isClaudeHeldAuthError(limits)
}

export function canRequestUsageReading(
  provider: 'claude' | 'codex',
  limits: ProviderRateLimits | null,
  now: number,
  checkedAt: number | null,
  failureRetryDue: boolean,
  admitted: AutomaticReadingMark | undefined,
  currentSource: { home: string; provenance: string } | undefined,
  notWithinMs: number | undefined
): boolean {
  const heldClaudeAuth = provider === 'claude' && isClaudeHeldAuthError(limits)
  if (limits?.status === 'error') {
    const due = heldClaudeAuth ? isFreshRefetchDue(now, checkedAt, MIN_REFETCH_MS) : failureRetryDue
    if (!due) {
      return false
    }
  }
  if (notWithinMs !== undefined) {
    const effectiveCheckedAt = limits?.status === 'ok' || heldClaudeAuth ? checkedAt : null
    // After a switch, another account's read says nothing about this one.
    const sameAccount = admitted?.source === currentSource
    const last = Math.max(
      (sameAccount && admitted?.at) || Number.NEGATIVE_INFINITY,
      effectiveCheckedAt ?? Number.NEGATIVE_INFINITY
    )
    if (now - last < notWithinMs) {
      return false
    }
  }
  return true
}

function mergeRequestedAt(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) {
    return b
  }
  return b === undefined ? a : Math.min(a, b)
}

export function buildImmediateFullFetchOptions(
  options: FullFetchOptions | undefined,
  currentTargetKey: string,
  startedAt: number
): FullFetchOptions {
  const explicitKey = options?.explicit ? options.explicitTargetKey || currentTargetKey : undefined
  const requestedAt = options?.requestedAt ?? (options?.force ? startedAt : undefined)
  return {
    force: Boolean(options?.force),
    ...(options?.scheduled ? { scheduled: true } : {}),
    explicit: Boolean(explicitKey),
    ...(explicitKey ? { explicitTargetKey: explicitKey } : {}),
    ...(requestedAt !== undefined
      ? { requestedAt, requestedTargetKey: options?.requestedTargetKey || currentTargetKey }
      : {})
  }
}

export function mergeQueuedFullFetch(
  existing: QueuedFullFetch | null,
  incoming: FullFetchOptions,
  currentTargetKey: string,
  now: number
): QueuedFullFetch {
  const keepExplicit =
    existing?.explicit && existing.explicitTargetKey === currentTargetKey ? currentTargetKey : ''
  const explicitKey = incoming.explicit
    ? incoming.explicitTargetKey || currentTargetKey
    : keepExplicit
  const sameRequestedTarget =
    existing?.requestedAt !== undefined &&
    (existing.requestedTargetKey ?? currentTargetKey) === currentTargetKey
  const requestedAt = mergeRequestedAt(
    sameRequestedTarget ? existing.requestedAt : undefined,
    incoming.requestedAt ?? now
  )
  return {
    force: Boolean(existing?.force || incoming.force),
    ...(existing?.scheduled || incoming.scheduled ? { scheduled: true } : {}),
    explicit: Boolean(explicitKey),
    ...(explicitKey ? { explicitTargetKey: explicitKey } : {}),
    ...(requestedAt !== undefined ? { requestedAt, requestedTargetKey: currentTargetKey } : {})
  }
}

export function requeueFullFetchOnGenerationChange(
  existing: QueuedFullFetch | null,
  current: FullFetchOptions | undefined,
  currentTargetKey: string,
  claudeGenerationChanged: boolean
): QueuedFullFetch {
  const matchesTarget = (entry?: { explicit?: boolean; explicitTargetKey?: string } | null) =>
    Boolean(entry?.explicit && (entry.explicitTargetKey ?? currentTargetKey) === currentTargetKey)
  const explicit = matchesTarget(existing) || (!claudeGenerationChanged && matchesTarget(current))
  const existingReqAt =
    existing?.requestedAt !== undefined &&
    (existing.requestedTargetKey ?? currentTargetKey) === currentTargetKey
      ? existing.requestedAt
      : undefined
  const currentReqAt =
    !claudeGenerationChanged &&
    current?.requestedAt !== undefined &&
    (current.requestedTargetKey ?? currentTargetKey) === currentTargetKey
      ? current.requestedAt
      : undefined
  const requestedAt = mergeRequestedAt(existingReqAt, currentReqAt)
  return {
    force: Boolean(existing?.force || current?.force),
    ...(existing?.scheduled || current?.scheduled ? { scheduled: true } : {}),
    explicit,
    ...(explicit ? { explicitTargetKey: currentTargetKey } : {}),
    ...(requestedAt !== undefined ? { requestedAt, requestedTargetKey: currentTargetKey } : {})
  }
}

export function mergeQueuedGatedFetch(
  existing: QueuedGatedFetch,
  incoming: { allowDisabled?: boolean; explicit?: boolean; requestedAt?: number },
  targetKey: string,
  now: number
): Exclude<QueuedGatedFetch, false> {
  const compatible = existing && (!targetKey || existing.targetKey === targetKey) ? existing : null
  const requestedAt = targetKey
    ? mergeRequestedAt(compatible?.requestedAt, incoming.requestedAt ?? now)
    : undefined
  return {
    allowDisabled: Boolean(compatible?.allowDisabled || incoming.allowDisabled),
    explicit: Boolean(compatible?.explicit || incoming.explicit),
    targetKey,
    ...(requestedAt !== undefined ? { requestedAt } : {})
  }
}

export function resolveFullCycleClaudePlan(
  options: FullFetchOptions | undefined,
  targetKey: string,
  disabled: boolean,
  oauthEnabled: boolean,
  blocked: boolean
): {
  gated: boolean
  keepStartState: boolean
  explicit: boolean
  requestedAt: number | undefined
} {
  const gated = disabled || !oauthEnabled || blocked
  const explicit = Boolean(
    options?.explicit && (options.explicitTargetKey ?? targetKey) === targetKey
  )
  const requestedAt =
    options?.requestedAt !== undefined && (options.requestedTargetKey ?? targetKey) === targetKey
      ? options.requestedAt
      : undefined
  return { gated, keepStartState: gated && (disabled || oauthEnabled), explicit, requestedAt }
}
