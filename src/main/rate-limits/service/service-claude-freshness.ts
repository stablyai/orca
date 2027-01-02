import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { isWslDistroNotRunningRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'

export const MIN_REFETCH_MS = 5 * 60 * 1000
const CLAUDE_HELD_AUTH_FAILURE_KINDS: ReadonlySet<string> = new Set([
  'stale-token',
  'missing-credentials',
  'missing-scope',
  'no-subscription',
  'usage-unavailable'
])

export type ClaudeQueueScope = { k: string; g: number }
export type AutomaticReadingMark = {
  at: number
  source: { home: string; provenance: string } | undefined
}
export type FullFetchOptions = {
  force?: boolean
  scheduled?: boolean
  explicit?: boolean
  /** False when the caller refreshed without naming CodeBuddy; only a named request may bypass its rejected-login lock. */
  codebuddyExplicit?: boolean
  explicitTargetKey?: string
  requestedAt?: number
  requestedTargetKey?: string
  claudeGen?: number
}
export type QueuedFullFetch = FullFetchOptions & { force: boolean }
export type QueuedGatedFetch =
  | false
  | {
      allowDisabled: boolean
      explicit?: boolean
      targetKey?: string
      requestedAt?: number
      claudeGen?: number
    }

export const isClaudeHeldAuthError = (limits: ProviderRateLimits | null | undefined): boolean =>
  limits?.status === 'error' &&
  typeof limits.usageMetadata?.failureKind === 'string' &&
  CLAUDE_HELD_AUTH_FAILURE_KINDS.has(limits.usageMetadata.failureKind)

export const isClaudeMissingCredentialsUnavailable = (
  limits: ProviderRateLimits | null | undefined
): boolean =>
  limits?.status === 'unavailable' && limits.usageMetadata?.failureKind === 'missing-credentials'

export function isNonRetryableScheduledFailure(
  provider: string,
  limits: ProviderRateLimits
): boolean {
  const kind = limits.usageMetadata?.failureKind
  return (
    kind === 'missing-scope' ||
    kind === 'no-subscription' ||
    kind === 'usage-unavailable' ||
    // Re-read once the distro runs; a retry timer would only list distros.
    isWslDistroNotRunningRefusal(limits.error) ||
    (provider === 'claude' && isClaudeHeldAuthError(limits)) ||
    ((provider === 'kimi' || provider === 'codebuddy') && kind === 'delegated-refresh-required') ||
    (provider === 'codebuddy' && kind === 'stale-token')
  )
}

export const isFreshRefetchDue = (
  now: number,
  checkedAt: number | null,
  minRefetchMs: number
): boolean => checkedAt === null || now < checkedAt || now - checkedAt >= minRefetchMs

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
  const heldClaudeAuth =
    provider === 'claude' &&
    (isClaudeHeldAuthError(limits) || isClaudeMissingCredentialsUnavailable(limits))
  if (heldClaudeAuth) {
    if (!isFreshRefetchDue(now, checkedAt, MIN_REFETCH_MS)) {
      return false
    }
  } else if (limits?.status === 'error' && !failureRetryDue) {
    return false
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

function mergeClaudeRequestedAt(
  existingAt: number | undefined,
  existingExplicit: boolean,
  incomingAt: number | undefined,
  incomingExplicit: boolean
): number | undefined {
  if (existingAt === undefined || incomingAt === undefined) {
    return existingAt ?? incomingAt
  }
  if (existingExplicit !== incomingExplicit) {
    return incomingExplicit ? incomingAt : existingAt
  }
  return existingExplicit ? Math.max(existingAt, incomingAt) : Math.min(existingAt, incomingAt)
}

const scopedExplicit = (e: FullFetchOptions | null | undefined, scope: ClaudeQueueScope) =>
  Boolean(e?.claudeGen === scope.g && e.explicit && (e.explicitTargetKey ?? scope.k) === scope.k)

const scopedRequestedAt = (e: FullFetchOptions | null | undefined, scope: ClaudeQueueScope) =>
  e?.claudeGen === scope.g &&
  e.requestedAt !== undefined &&
  (e.requestedTargetKey ?? scope.k) === scope.k
    ? e.requestedAt
    : undefined

const buildFullEntry = (
  force: boolean,
  scheduled: boolean,
  explicitKey: string,
  requestedAt: number | undefined,
  scope: ClaudeQueueScope,
  reqTargetKey = scope.k,
  alwaysStampGen = false
): QueuedFullFetch => ({
  force,
  ...(scheduled ? { scheduled: true } : {}),
  explicit: Boolean(explicitKey),
  ...(explicitKey ? { explicitTargetKey: explicitKey } : {}),
  ...(requestedAt !== undefined ? { requestedAt, requestedTargetKey: reqTargetKey } : {}),
  ...(alwaysStampGen || explicitKey || requestedAt !== undefined ? { claudeGen: scope.g } : {})
})

export const matchesClaudeQueueScope = (
  entry: { targetKey?: string; claudeGen?: number },
  scope: ClaudeQueueScope
): boolean => entry.targetKey === scope.k && entry.claudeGen === scope.g

export function buildImmediateFullFetchOptions(
  options: FullFetchOptions | undefined,
  scope: ClaudeQueueScope,
  startedAt: number
): FullFetchOptions {
  const explicitKey = options?.explicit ? options.explicitTargetKey || scope.k : ''
  const requestedAt = options?.requestedAt ?? (options?.force ? startedAt : undefined)
  const reqTarget = options?.requestedTargetKey || scope.k
  return buildFullEntry(
    Boolean(options?.force),
    Boolean(options?.scheduled),
    explicitKey,
    requestedAt,
    scope,
    reqTarget,
    true
  )
}

export function mergeQueuedFullFetch(
  existing: QueuedFullFetch | null,
  incoming: FullFetchOptions,
  scope: ClaudeQueueScope,
  now: number
): QueuedFullFetch {
  const existingExplicit = scopedExplicit(existing, scope)
  const incomingExplicit = Boolean(incoming.explicit)
  const explicitKey = incomingExplicit
    ? incoming.explicitTargetKey || scope.k
    : existingExplicit
      ? scope.k
      : ''
  const incomingAt = incoming.requestedAt ?? (incoming.force || incoming.explicit ? now : undefined)
  const requestedAt = mergeClaudeRequestedAt(
    scopedRequestedAt(existing, scope),
    existingExplicit,
    incomingAt,
    incomingExplicit
  )
  return buildFullEntry(
    Boolean(existing?.force || incoming.force),
    Boolean(existing?.scheduled || incoming.scheduled),
    explicitKey,
    requestedAt,
    scope
  )
}

export function requeueFullFetchOnGenerationChange(
  existing: QueuedFullFetch | null,
  current: FullFetchOptions | undefined,
  scope: ClaudeQueueScope,
  claudeGenerationChanged: boolean
): QueuedFullFetch {
  const existingExplicit = scopedExplicit(existing, scope)
  const currentExplicit = !claudeGenerationChanged && scopedExplicit(current, scope)
  const requestedAt = mergeClaudeRequestedAt(
    claudeGenerationChanged ? undefined : scopedRequestedAt(current, scope),
    currentExplicit,
    scopedRequestedAt(existing, scope),
    existingExplicit
  )
  return buildFullEntry(
    Boolean(existing?.force || current?.force),
    Boolean(existing?.scheduled || current?.scheduled),
    existingExplicit || currentExplicit ? scope.k : '',
    requestedAt,
    scope
  )
}

export function mergeQueuedGatedFetch(
  existing: QueuedGatedFetch,
  incoming: { allowDisabled?: boolean; explicit?: boolean; requestedAt?: number },
  scope: ClaudeQueueScope | null,
  now: number
): Exclude<QueuedGatedFetch, false> {
  const compatible =
    existing && (!scope || matchesClaudeQueueScope(existing, scope)) ? existing : null
  const requestedAt = scope
    ? mergeClaudeRequestedAt(
        compatible?.requestedAt,
        Boolean(compatible?.explicit),
        incoming.requestedAt ?? now,
        Boolean(incoming.explicit)
      )
    : undefined
  return {
    allowDisabled: Boolean(compatible?.allowDisabled || incoming.allowDisabled),
    explicit: Boolean(compatible?.explicit || incoming.explicit),
    targetKey: scope?.k ?? '',
    ...(requestedAt !== undefined ? { requestedAt } : {}),
    ...(scope ? { claudeGen: scope.g } : {})
  }
}

export function resolveFullCycleClaudePlan(
  options: FullFetchOptions | undefined,
  scope: ClaudeQueueScope,
  disabled: boolean,
  oauthEnabled: boolean,
  blocked: boolean
) {
  const gated = disabled || !oauthEnabled || blocked
  return {
    gated,
    keepStartState: gated && (disabled || oauthEnabled),
    explicit: scopedExplicit(options, scope),
    requestedAt: scopedRequestedAt(options, scope)
  }
}

const claudePayloadKey = (r: ProviderRateLimits) =>
  JSON.stringify([r.session, r.weekly, r.fableWeekly, r.monthly, r.extraUsage])

export function isIdenticalClaudeObservation(
  prev: ProviderRateLimits | null,
  next: ProviderRateLimits | null
): boolean {
  if (prev === next || !prev || !next) {
    return prev === next
  }
  const [am, bm] = [prev.usageMetadata, next.usageMetadata]
  const [ar, br] = [am?.readingAccount, bm?.readingAccount]
  const sameMeta =
    am?.failureKind === bm?.failureKind &&
    am?.authProvenance === bm?.authProvenance &&
    am?.retryAtMs === bm?.retryAtMs &&
    am?.source === bm?.source &&
    am?.hydrated === bm?.hydrated &&
    ar?.accountId === br?.accountId &&
    ar?.runtime === br?.runtime &&
    ar?.wslDistro === br?.wslDistro
  return (
    sameMeta &&
    prev.status === next.status &&
    prev.updatedAt === next.updatedAt &&
    prev.error === next.error &&
    prev.planType === next.planType &&
    claudePayloadKey(prev) === claudePayloadKey(next)
  )
}
