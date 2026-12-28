import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { cancelUnreadResponseBody } from '../../../lib/unread-response-body'
import { getRateLimitHttpClient } from '../../rate-limit-http-client'
import { parseUsageRetryAfterMs } from '../usage-retry-after'
import type { ZcodeUsageCredentials } from './zcode-usage-credentials'
import { isPlainRecord } from '#shared/validation/plain-record'

export type ZcodeTeamScope = {
  organizationId: string
  projectId: string
}

export type ZcodeQuotaAttempt =
  | { kind: 'ok'; reading: ProviderRateLimits }
  | { kind: 'api-error'; code: unknown; message: string; reading: ProviderRateLimits }
  | { kind: 'transient'; reading: ProviderRateLimits }
  | { kind: 'failed'; reading: ProviderRateLimits }

const TEAM_LOOKUP_HINT =
  'No personal GLM Coding Plan found for this key. If this is a Team Coding Plan key, automatic team lookup did not return a Team project.'

export type ZcodeTeamDiscoveryResult =
  | { kind: 'ok'; batch: ZcodeTeamScope[]; hasMore: boolean }
  | { kind: 'transient'; rateLimited?: boolean; retryAtMs?: number | null }
  | { kind: 'unavailable' }

const TEAM_CACHE_MAX = 16
const MAX_ATTEMPTED_KEYS = 256
const TEAM_SCOPE_CACHE_TTL_MS = 30 * 60 * 1000
const TEAM_DISCOVERY_NEGATIVE_TTL_MS = 15 * 60 * 1000
export const MAX_TEAM_PROBES_PER_REFRESH = 3
const TEAM_PROJECT_TYPE = 2
// Matches BigModel's Chinese "不存在 coding plan" error using ASCII escapes for the orcad bundle check.
const MISSING_PERSONAL_PLAN_PATTERN = /\u4e0d\u5b58\u5728\s*coding\s*plan|no\s+coding\s+plan/i

type TeamDiscoveryProgress = {
  attemptedKeys: Set<string>
  negativeUntil: number
  expiresAt: number
}

const teamScopeCache = new Map<string, { scope: ZcodeTeamScope; expiresAt: number }>()
const teamDiscoveryState = new Map<string, TeamDiscoveryProgress>()

function readHeaderValue(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  return trimmed && /^[\x20-\x7e]+$/.test(trimmed) ? trimmed : null
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key)
  if (map.size >= TEAM_CACHE_MAX) {
    const oldestKey = map.keys().next().value
    if (oldestKey !== undefined) {
      map.delete(oldestKey)
    }
  }
  map.set(key, value)
}

export function isSameZcodeTeamScope(left: ZcodeTeamScope, right: ZcodeTeamScope): boolean {
  return left.organizationId === right.organizationId && left.projectId === right.projectId
}

export function isMissingPersonalCodingPlanError(code: unknown, message: string): boolean {
  return code === 500 && MISSING_PERSONAL_PLAN_PATTERN.test(message)
}

export function getCachedZcodeTeamScope(authProvenance: string): ZcodeTeamScope | null {
  const entry = teamScopeCache.get(authProvenance)
  if (!entry) {
    return null
  }
  if (entry.expiresAt <= Date.now()) {
    teamScopeCache.delete(authProvenance)
    return null
  }
  return entry.scope
}

export function setCachedZcodeTeamScope(authProvenance: string, scope: ZcodeTeamScope): void {
  teamDiscoveryState.delete(authProvenance)
  setBounded(teamScopeCache, authProvenance, {
    scope,
    expiresAt: Date.now() + TEAM_SCOPE_CACHE_TTL_MS
  })
}

export function deleteCachedZcodeTeamScope(authProvenance: string): void {
  teamScopeCache.delete(authProvenance)
}

function teamScopeKey(scope: ZcodeTeamScope): string {
  return `${scope.organizationId}\0${scope.projectId}`
}

export function getZcodeTeamDiscoveryCursor(authProvenance: string): {
  attemptedKeys: ReadonlySet<string>
  inNegativeCooldown: boolean
} {
  const now = Date.now()
  const entry = teamDiscoveryState.get(authProvenance)
  if (!entry || entry.expiresAt <= now) {
    teamDiscoveryState.delete(authProvenance)
    return { attemptedKeys: new Set(), inNegativeCooldown: false }
  }
  return { attemptedKeys: entry.attemptedKeys, inNegativeCooldown: entry.negativeUntil > now }
}

export function recordZcodeTeamDiscoveryProgress(
  authProvenance: string,
  attemptedKeys: Set<string>,
  markNegative: boolean
): void {
  const now = Date.now()
  setBounded(teamDiscoveryState, authProvenance, {
    attemptedKeys: markNegative ? new Set() : attemptedKeys,
    negativeUntil: markNegative ? now + TEAM_DISCOVERY_NEGATIVE_TTL_MS : 0,
    expiresAt: now + TEAM_SCOPE_CACHE_TTL_MS
  })
}

export const zcodeCustomerInfoUrl = (quotaUrl: string): string =>
  `${new URL(quotaUrl).origin}/api/biz/customer/getCustomerInfo`
export const zcodeTeamQuotaUrl = (quotaUrl: string): string => `${quotaUrl}?type=2`

export async function discoverZcodeTeamScopes(
  credentials: ZcodeUsageCredentials,
  signal: AbortSignal,
  options: {
    attemptedKeys: ReadonlySet<string>
    maxBatch: number
    excludeScope: ZcodeTeamScope | null
  }
): Promise<ZcodeTeamDiscoveryResult> {
  let customerInfoUrl: string
  try {
    customerInfoUrl = zcodeCustomerInfoUrl(credentials.quotaUrl)
  } catch {
    return { kind: 'unavailable' }
  }

  let response: Response
  try {
    response = await getRateLimitHttpClient().fetch(customerInfoUrl, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      headers: {
        Authorization: credentials.apiKey,
        'Accept-Language': 'en-US,en',
        'Content-Type': 'application/json'
      },
      signal
    })
  } catch {
    return { kind: 'transient' }
  }

  if (!response.ok) {
    const retryAfterMs =
      response.status === 429 || response.status >= 500
        ? parseUsageRetryAfterMs(response.headers.get('Retry-After'))
        : null
    await cancelUnreadResponseBody(response)
    const retryAtMs = retryAfterMs !== null ? Date.now() + retryAfterMs : null
    if (response.status === 429) {
      return { kind: 'transient', rateLimited: true, retryAtMs }
    }
    return response.status >= 500 ? { kind: 'transient', retryAtMs } : { kind: 'unavailable' }
  }

  let payload: unknown
  try {
    payload = await response.json()
  } catch (error) {
    return error instanceof SyntaxError ? { kind: 'unavailable' } : { kind: 'transient' }
  }
  if (!isPlainRecord(payload)) {
    return { kind: 'unavailable' }
  }
  const code = payload.code
  if (code !== undefined && code !== 0 && code !== 200) {
    return { kind: 'unavailable' }
  }
  const data = isPlainRecord(payload.data) ? payload.data : null
  const organizations = Array.isArray(data?.organizations) ? data.organizations : []

  const seen = new Set<string>()
  const batch: ZcodeTeamScope[] = []
  let hasMore = false

  for (const org of organizations) {
    if (!isPlainRecord(org)) {
      continue
    }
    const organizationId = readHeaderValue(org.organizationId)
    if (!organizationId || !Array.isArray(org.projects)) {
      continue
    }
    for (const project of org.projects) {
      if (!isPlainRecord(project)) {
        continue
      }
      const projectType = project.projectType
      if (projectType !== TEAM_PROJECT_TYPE && projectType !== String(TEAM_PROJECT_TYPE)) {
        continue
      }
      const projectId = readHeaderValue(project.projectId)
      if (!projectId) {
        continue
      }
      const scope: ZcodeTeamScope = { organizationId, projectId }
      if (options.excludeScope && isSameZcodeTeamScope(scope, options.excludeScope)) {
        continue
      }
      const key = teamScopeKey(scope)
      if (seen.has(key) || options.attemptedKeys.has(key)) {
        continue
      }
      seen.add(key)
      if (batch.length < options.maxBatch) {
        batch.push(scope)
      } else {
        hasMore = true
        break
      }
    }
    if (hasMore) {
      break
    }
  }

  return { kind: 'ok', batch, hasMore }
}

export async function resolveZcodeTeamQuotaFallback(args: {
  credentials: ZcodeUsageCredentials
  signal: AbortSignal
  rejectedTeamScope: ZcodeTeamScope | null
  rejectedTeamReading: ProviderRateLimits | null
  requestScope: (scope: ZcodeTeamScope) => Promise<ZcodeQuotaAttempt>
  buildError: (
    message: string,
    failureKind: UsageRateLimitFailureKind,
    retryAtMs?: number | null
  ) => ProviderRateLimits
}): Promise<ProviderRateLimits> {
  const { credentials, signal, rejectedTeamScope, rejectedTeamReading, requestScope, buildError } =
    args
  const cursor = getZcodeTeamDiscoveryCursor(credentials.authProvenance)
  if (cursor.inNegativeCooldown) {
    return rejectedTeamReading ?? buildError(TEAM_LOOKUP_HINT, 'parse')
  }

  const discovery = await discoverZcodeTeamScopes(credentials, signal, {
    attemptedKeys: cursor.attemptedKeys,
    maxBatch: MAX_TEAM_PROBES_PER_REFRESH,
    excludeScope: rejectedTeamScope
  })
  if (signal.aborted || discovery.kind === 'transient') {
    return discovery.kind === 'transient' && discovery.rateLimited
      ? buildError('ZCode team lookup rate limited (429)', 'rate-limited', discovery.retryAtMs)
      : buildError(
          'ZCode team lookup failed',
          'network',
          discovery.kind === 'transient' ? discovery.retryAtMs : null
        )
  }
  if (discovery.kind === 'unavailable') {
    return rejectedTeamReading ?? buildError(TEAM_LOOKUP_HINT, 'parse')
  }
  if (discovery.batch.length === 0) {
    recordZcodeTeamDiscoveryProgress(credentials.authProvenance, new Set(), true)
    return rejectedTeamReading ?? buildError(TEAM_LOOKUP_HINT, 'parse')
  }

  const nextAttempted = new Set(cursor.attemptedKeys)
  let probed = 0
  let lastTeamReading: ProviderRateLimits | null = null
  for (const scope of discovery.batch) {
    const attempt = await requestScope(scope)
    if (attempt.kind === 'ok') {
      setCachedZcodeTeamScope(credentials.authProvenance, scope)
      return attempt.reading
    }
    if (signal.aborted || attempt.kind === 'transient') {
      if (probed > 0) {
        recordZcodeTeamDiscoveryProgress(credentials.authProvenance, nextAttempted, false)
      }
      return attempt.reading
    }
    if (nextAttempted.size < MAX_ATTEMPTED_KEYS) {
      nextAttempted.add(teamScopeKey(scope))
    }
    probed += 1
    lastTeamReading = attempt.reading
  }

  const exhausted = !discovery.hasMore || nextAttempted.size >= MAX_ATTEMPTED_KEYS
  recordZcodeTeamDiscoveryProgress(credentials.authProvenance, nextAttempted, exhausted)
  return lastTeamReading ?? rejectedTeamReading ?? buildError(TEAM_LOOKUP_HINT, 'parse')
}
