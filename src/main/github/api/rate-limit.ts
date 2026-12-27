// Breakers are host/runtime/account-scoped; bound accounts probe and isolate their own quota.
import type {
  GetRateLimitResult,
  GitHubRateLimitBucket,
  GitHubRateLimitSnapshot
} from '../../../shared/github/api/rate-limit-types'
import { isDefaultGitHubHost } from '../../../shared/github/repositories/repository-identity-key'
import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { errorMessage } from '../../../shared/errors/error-message'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import {
  clearGhRateLimitBlock,
  getGhRateLimitBlockedUntilMs,
  ghRateLimitScopeKey,
  parseGhRateLimitScopeKey,
  recordGhPrimaryRateLimit,
  registerGhRateLimitResetProbe,
  type GhRateLimitBucket
} from '../../git/command-runner/hosted-cli/gh-rate-limit-breaker'
import {
  rejectReleaseApiToken,
  resolveReleaseApiToken
} from '../../updater/releases/updater-release-api-token'
import { registerGitHubReleaseApiAuthHooks } from './github-release-fetch'
import type { GitHubRestResponse } from './github-rest-response'
import {
  currentRateLimitReading,
  debitRateLimitReading,
  recordRateLimitReading,
  type RateLimitBucketKind
} from './rate-limit-windows'

// GET /rate_limit is quota-exempt; caching avoids a subprocess per refresh.
const RATE_LIMIT_CACHE_TTL_MS = 30_000
let cached: GitHubRateLimitSnapshot | null = null
// Negative-cache failures, including Enterprise hosts with rate limiting disabled.
let probeFailure: { at: number; error: string } | null = null

// gh slot holders await probes, so probes use their own limiter; probe holders acquire nothing else.
const probeLimiter = new PrioritySemaphore(2)
const NATIVE_PROBE_PRIORITY = 0
const SCOPE_PROBE_PRIORITY = 1

async function runRateLimitProbe(
  priority: number,
  options: { host: string; wslDistro?: string; ghAccount?: { host: string; user: string } }
): Promise<string> {
  const releaseProbe = await probeLimiter.acquire(priority)
  try {
    const { stdout } = await ghExecFileAsync(['api', 'rate_limit'], {
      encoding: 'utf-8',
      ...options
    })
    return stdout
  } finally {
    releaseProbe()
  }
}

type GhRateLimitPayload = {
  resources?: {
    core?: { limit?: number; remaining?: number; reset?: number }
    search?: { limit?: number; remaining?: number; reset?: number }
    graphql?: { limit?: number; remaining?: number; reset?: number }
  }
}

function parseBucket(
  raw:
    | {
        limit?: number
        remaining?: number
        reset?: number
      }
    | undefined
): GitHubRateLimitBucket {
  // Missing buckets represent unknown budget, not available capacity.
  return {
    limit: typeof raw?.limit === 'number' ? raw.limit : 0,
    remaining: typeof raw?.remaining === 'number' ? raw.remaining : 0,
    resetAt: typeof raw?.reset === 'number' ? raw.reset : Math.floor(Date.now() / 1000)
  }
}

// Circuit-breaker floors: enough budget for one user flow; search paginates by 1, so 2 leaves a safety click under the 30/min cap.
const MIN_REMAINING_CORE = 50
const MIN_REMAINING_GRAPHQL = 50
const MIN_REMAINING_SEARCH = 2

/** Advisory failure envelope; absent readings fail open so callers can choose their own UI copy. */
export function rateLimitGuard(bucket: RateLimitBucketKind):
  | { blocked: false }
  | {
      blocked: true
      remaining: number
      limit: number
      resetAt: number
    } {
  // Real 403s can exhaust quota before any snapshot exists.
  const breakerBlockedUntilMs = getGhRateLimitBlockedUntilMs(bucket)
  if (breakerBlockedUntilMs !== null) {
    return {
      blocked: true,
      remaining: 0,
      limit: currentRateLimitReading(bucket)?.limit ?? 0,
      resetAt: Math.ceil(breakerBlockedUntilMs / 1000)
    }
  }
  const b = currentRateLimitReading(bucket)
  if (!b) {
    return { blocked: false }
  }
  const floor =
    bucket === 'core'
      ? MIN_REMAINING_CORE
      : bucket === 'graphql'
        ? MIN_REMAINING_GRAPHQL
        : MIN_REMAINING_SEARCH
  if (b.remaining < floor) {
    return { blocked: true, remaining: b.remaining, limit: b.limit, resetAt: b.resetAt }
  }
  return { blocked: false }
}

/** Debit spawns between readings so bursts cannot overrun the budget. */
export function noteRateLimitSpend(bucket: RateLimitBucketKind, cost = 1): void {
  debitRateLimitReading(bucket, cost)
}

type RateLimitExecutionScope = {
  wslDistro?: string
  cwd?: string
  ghAccount?: { host: string; user: string }
}

// This snapshot covers ambient native github.com only; Enterprise, WSL, and bound accounts use scoped breakers.
export function spendsSharedGitHubComQuota(
  repository: { host?: string } | null | undefined,
  executionOptions?: RateLimitExecutionScope
): boolean {
  if (
    !isDefaultGitHubHost(repository?.host) ||
    executionOptions?.wslDistro ||
    executionOptions?.ghAccount
  ) {
    return false
  }
  // UNC cwd selects distro execution on every host; exclude its distinct quota.
  return !(executionOptions?.cwd && isWslUncPath(executionOptions.cwd))
}

export function repositoryRateLimitGuard(
  repository: { host?: string } | null | undefined,
  bucket: RateLimitBucketKind,
  executionOptions?: RateLimitExecutionScope
): ReturnType<typeof rateLimitGuard> {
  return spendsSharedGitHubComQuota(repository, executionOptions)
    ? rateLimitGuard(bucket)
    : { blocked: false }
}

export function noteRepositoryRateLimitSpend(
  repository: { host?: string } | null | undefined,
  bucket: RateLimitBucketKind,
  cost = 1,
  executionOptions?: RateLimitExecutionScope
): void {
  if (spendsSharedGitHubComQuota(repository, executionOptions)) {
    noteRateLimitSpend(bucket, cost)
  }
}

/** Keeps the balance a response reported, which `rate_limit` can miss for other endpoints. */
export function noteRepositoryRateLimitResponse(
  repository: { host?: string } | null | undefined,
  response: GitHubRestResponse,
  executionOptions?: RateLimitExecutionScope
): void {
  // A refused credential reports the anonymous quota.
  if (
    response.rateLimit &&
    response.status < 400 &&
    spendsSharedGitHubComQuota(repository, executionOptions)
  ) {
    recordRateLimitReading(response.rateLimit.bucket, response.rateLimit)
  }
}

// Share one exempt probe to refine reset time or clear an obsolete block after a 403 burst.
let resetRefinementInFlight: Promise<void> | null = null

function refineBreakerFromSnapshot(): void {
  if (resetRefinementInFlight) {
    return
  }
  resetRefinementInFlight = (async () => {
    try {
      const result = await getRateLimit({ force: true })
      if (!result.ok) {
        return
      }
      for (const bucket of ['core', 'search', 'graphql'] as GhRateLimitBucket[]) {
        const b = result.snapshot[bucket]
        if (b.limit > 0 && b.remaining <= 0) {
          recordGhPrimaryRateLimit(bucket, b.resetAt * 1000)
        } else if (b.limit > 0) {
          clearGhRateLimitBlock(bucket)
        }
      }
    } finally {
      resetRefinementInFlight = null
    }
  })()
}

const DEFAULT_BREAKER_SCOPE = ghRateLimitScopeKey('native', 'github.com')
// Isolate probe lifetimes and failure cooldowns by host/runtime so one scope cannot starve another.
const scopeRefinementInFlight = new Map<string, Promise<void>>()
const scopeProbeFailureAtMs = new Map<string, number>()
const SCOPE_PROBE_FAILURE_MAX_ENTRIES = 512

function rememberScopeProbeFailure(scope: string, failedAt: number): void {
  for (const [key, at] of scopeProbeFailureAtMs) {
    if (failedAt - at >= RATE_LIMIT_CACHE_TTL_MS) {
      scopeProbeFailureAtMs.delete(key)
    }
  }
  scopeProbeFailureAtMs.delete(scope)
  scopeProbeFailureAtMs.set(scope, failedAt)
  while (scopeProbeFailureAtMs.size > SCOPE_PROBE_FAILURE_MAX_ENTRIES) {
    const oldestKey = scopeProbeFailureAtMs.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    scopeProbeFailureAtMs.delete(oldestKey)
  }
}

function refineBreakerForScope(scope: string): void {
  if (scope === DEFAULT_BREAKER_SCOPE) {
    refineBreakerFromSnapshot()
    return
  }
  const parts = parseGhRateLimitScopeKey(scope)
  if (!parts || scopeRefinementInFlight.has(scope)) {
    return
  }
  // Failed refinement retains the fallback block; negative-cache disabled-limit Enterprise probes.
  const failedAt = scopeProbeFailureAtMs.get(scope)
  if (failedAt !== undefined && Date.now() - failedAt < RATE_LIMIT_CACHE_TTL_MS) {
    return
  }
  const probe = (async () => {
    try {
      // Query the tripping runtime/host/account, independently of the shared native snapshot.
      const stdout = await runRateLimitProbe(SCOPE_PROBE_PRIORITY, {
        host: parts.host,
        ...(parts.runtime === 'wsl' ? { wslDistro: parts.wslDistro } : {}),
        ...(parts.accountUser ? { ghAccount: { host: parts.host, user: parts.accountUser } } : {})
      })
      const parsed = JSON.parse(stdout) as GhRateLimitPayload
      scopeProbeFailureAtMs.delete(scope)
      // Refine only this scope's buckets; never overwrite the native github.com snapshot.
      for (const bucket of ['core', 'search', 'graphql'] as GhRateLimitBucket[]) {
        const b = parseBucket(parsed.resources?.[bucket])
        if (b.limit > 0 && b.remaining <= 0) {
          recordGhPrimaryRateLimit(bucket, b.resetAt * 1000, scope)
        } else if (b.limit > 0) {
          clearGhRateLimitBlock(bucket, scope)
        }
      }
    } catch {
      // Pasted hosts are user-controlled; bound retained failures across them.
      rememberScopeProbeFailure(scope, Date.now())
    } finally {
      scopeRefinementInFlight.delete(scope)
    }
  })()
  scopeRefinementInFlight.set(scope, probe)
}

registerGhRateLimitResetProbe((_bucket, scope) => refineBreakerForScope(scope))
registerGitHubReleaseApiAuthHooks({
  resolveToken: resolveReleaseApiToken,
  rejectToken: rejectReleaseApiToken,
  noteCoreSpend: () => noteRateLimitSpend('core', 1)
})

// Share cold probes; TTL caching cannot dedupe calls before the first result.
let probeInFlight: Promise<GetRateLimitResult> | null = null
// Forced callers must see quota read after their call, so they share one probe that starts when the running one settles.
let forcedFollowUp: PromiseWithResolvers<GetRateLimitResult> | null = null

function startProbe(): Promise<GetRateLimitResult> {
  const probe = fetchRateLimitSnapshot().finally(() => {
    // Hand off synchronously so no caller can join a follow-up after its probe has started.
    const next = forcedFollowUp
    forcedFollowUp = null
    probeInFlight = null
    next?.resolve(startProbe())
  })
  probeInFlight = probe
  return probe
}

export async function getRateLimit(options?: { force?: boolean }): Promise<GetRateLimitResult> {
  if (!options?.force && cached && Date.now() - cached.fetchedAt < RATE_LIMIT_CACHE_TTL_MS) {
    return { ok: true, snapshot: cached }
  }
  if (!options?.force && probeFailure && Date.now() - probeFailure.at < RATE_LIMIT_CACHE_TTL_MS) {
    return { ok: false, error: probeFailure.error }
  }
  if (!probeInFlight) {
    return startProbe()
  }
  if (!options?.force) {
    return probeInFlight
  }
  forcedFollowUp ??= Promise.withResolvers<GetRateLimitResult>()
  return forcedFollowUp.promise
}

async function fetchRateLimitSnapshot(): Promise<GetRateLimitResult> {
  try {
    // Pin the shared native snapshot against ambient GH_HOST redirection.
    const stdout = await runRateLimitProbe(NATIVE_PROBE_PRIORITY, { host: 'github.com' })
    const parsed = JSON.parse(stdout) as GhRateLimitPayload
    const snapshot: GitHubRateLimitSnapshot = {
      core: parseBucket(parsed.resources?.core),
      search: parseBucket(parsed.resources?.search),
      graphql: parseBucket(parsed.resources?.graphql),
      fetchedAt: Date.now()
    }
    cached = snapshot
    for (const bucket of ['core', 'search', 'graphql'] as const) {
      recordRateLimitReading(bucket, snapshot[bucket])
    }
    probeFailure = null
    return { ok: true, snapshot }
  } catch (err) {
    const message = errorMessage(err)
    probeFailure = { at: Date.now(), error: message }
    return { ok: false, error: message }
  }
}
