import { createHash } from 'node:crypto'
import { cancelUnreadResponseBody } from '../../../lib/unread-response-body'
import { parseUsageRetryAfterMs } from '../usage-retry-after'
import { readClaudePlanType } from './claude-oauth-credentials'
import {
  PROXY_NOT_SETTLED,
  requestClaudeOAuthEndpoint,
  type ClaudeUsageAccount
} from './claude-oauth-usage-request'

const OAUTH_PROFILE_URL = 'https://api.anthropic.com/api/oauth/profile'
const PROFILE_TIMEOUT_MS = 5_000
const PROFILE_TTL_MS = 24 * 60 * 60 * 1000
const FAILED_PROFILE_RETRY_MS = 10 * 60 * 1000
const MAX_CACHED_PROFILES = 64
// An unrecognised organization type must not displace the plan stored beside the token.
const KNOWN_PROFILE_PLAN = /^(pro|team|enterprise|max(_\d+x)?)$/i
const MAX_TIER_PLAN = /^max_\d+x$/i

// Marks a lookup that was not attempted, as opposed to one that failed.
const SKIPPED = Symbol('skipped')
// Marks a profile that answered with a plan we do not know (free, a new one), unlike a failure.
const UNKNOWN = Symbol('unknown')
// A failed lookup the profile endpoint rate limited, with the pause its Retry-After asks for.
type RateLimited = { retryAfterMs: number }
type ProfileLookup = string | typeof SKIPPED | typeof UNKNOWN | RateLimited | undefined

// credentialPlan is the credential's plan when the profile confirmed planType: once the credential
// names another plan, the plan changed since, and a carried or day-old planType no longer holds.
type CachedPlan = { planType: string; expiresAt: number; credentialPlan: string | undefined }
// Keyed by token digest: a re-login changes the token, so a stale plan is never reused.
// An expired plan stays as the last confirmed answer until the lookup that refreshes it succeeds.
const planByTokenDigest = new Map<string, CachedPlan>()
// Keyed by refresh token digest: an access token refresh keeps the login, a re-login replaces both.
const planByRefreshTokenHash = new Map<string, CachedPlan>()
const retryAfterByTokenDigest = new Map<string, number>()
const lookupsInFlight = new Map<string, Promise<void>>()
// Start order of the lookup that last answered for each login: an older token's lookup that ends
// later never replaces the newer answer, and a newer one that fails or skips blocks nothing.
const answeredLookupByRefreshTokenHash = new Map<string, number>()
let lookupsStarted = 0

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function planFromProfile(data: unknown): string | undefined {
  const org = isRecord(data) && isRecord(data.organization) ? data.organization : undefined
  const orgType = typeof org?.organization_type === 'string' ? org.organization_type.trim() : ''
  const plan = readClaudePlanType(orgType.replace(/^claude_/i, ''), org?.rate_limit_tier)
  return plan && KNOWN_PROFILE_PLAN.test(plan) ? plan : undefined
}

async function lookupProfilePlan(
  token: string,
  account: ClaudeUsageAccount | undefined,
  callerSignal: AbortSignal | undefined,
  shouldSkip: (() => boolean) | undefined
): Promise<ProfileLookup> {
  let skipped = false
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(), PROFILE_TIMEOUT_MS)
  // The refresh that started the lookup is cancelled: stop before sending the captured token.
  const stop = callerSignal ? AbortSignal.any([deadline.signal, callerSignal]) : deadline.signal
  try {
    const request = requestClaudeOAuthEndpoint(
      OAUTH_PROFILE_URL,
      token,
      {
        timeoutMs: PROFILE_TIMEOUT_MS,
        skipProxyBackoff: true,
        requireSettledProxy: true,
        // Read at the send itself: a hold or cancel can arrive while the proxy is being resolved.
        shouldAbortBeforeSend: () => {
          skipped ||= Boolean(shouldSkip?.())
          return skipped || stop.aborted
        }
      },
      stop,
      account
    ).then(async (response) => {
      if (!response.ok) {
        const retryAfterMs =
          response.status === 429
            ? parseUsageRetryAfterMs(response.headers.get('retry-after'))
            : null
        await cancelUnreadResponseBody(response)
        return retryAfterMs ? { retryAfterMs } : undefined
      }
      return planFromProfile(await response.json()) ?? UNKNOWN
    })
    // Proxy preparation ignores the signal, so the race is what frees the lookup at the deadline.
    const expired = new Promise<undefined>((resolve) =>
      stop.addEventListener('abort', () => resolve(undefined))
    )
    const plan = await Promise.race([request, expired])
    return callerSignal?.aborted ? SKIPPED : plan
  } catch (error) {
    if (callerSignal?.aborted || skipped) {
      return SKIPPED
    }
    // Not an error: the proxy policy was not settled, so this poll skips the lookup and a later one retries.
    return error instanceof Error && error.name === PROXY_NOT_SETTLED ? SKIPPED : undefined
  } finally {
    clearTimeout(timer)
  }
}

// Updating a key evicts nothing and moves it to the newest place; only a new key evicts the oldest.
function setNewest<T>(map: Map<string, T>, key: string, value: T): void {
  if (map.has(key)) {
    map.delete(key)
  } else if (map.size >= MAX_CACHED_PROFILES) {
    for (const oldest of map.keys()) {
      map.delete(oldest)
      break
    }
  }
  map.set(key, value)
}

// Only the latest-started lookup of a login that answered changes the login's plan.
function claimLoginAnswer(refreshTokenHash: string, lookupOrder: number): boolean {
  if ((answeredLookupByRefreshTokenHash.get(refreshTokenHash) ?? 0) > lookupOrder) {
    return false
  }
  setNewest(answeredLookupByRefreshTokenHash, refreshTokenHash, lookupOrder)
  return true
}

function rememberPlan(
  digest: string,
  refreshTokenHash: string | undefined,
  planType: ProfileLookup,
  credentialPlan: string | undefined,
  now: number,
  lookupOrder: number
): void {
  if (planType === SKIPPED) {
    return
  }
  if (planType === UNKNOWN) {
    // The profile answered, so the plan confirmed before no longer holds: the credential's shows.
    planByTokenDigest.delete(digest)
    if (refreshTokenHash && claimLoginAnswer(refreshTokenHash, lookupOrder)) {
      planByRefreshTokenHash.delete(refreshTokenHash)
    }
  } else if (typeof planType === 'string') {
    const cached = { planType, expiresAt: now + PROFILE_TTL_MS, credentialPlan }
    setNewest(planByTokenDigest, digest, cached)
    if (refreshTokenHash && claimLoginAnswer(refreshTokenHash, lookupOrder)) {
      setNewest(planByRefreshTokenHash, refreshTokenHash, cached)
    }
    retryAfterByTokenDigest.delete(digest)
    return
  }
  // A failure only schedules a retry; it never replaces a plan that is still fresh. An unknown plan
  // waits the same pause before it is asked again, and a rate limit waits longer when it asks to.
  const askedMs = typeof planType === 'object' ? planType.retryAfterMs : 0
  const retryMs = Math.max(FAILED_PROFILE_RETRY_MS, askedMs)
  setNewest(retryAfterByTokenDigest, digest, now + retryMs)
}

// A bare Max keeps a Max tier the credential already names (Ultra), otherwise a stale plan is replaced.
function planForCredential(planType: string, credentialPlan: string | undefined): string {
  return planType.toLowerCase() === 'max' && credentialPlan && MAX_TIER_PLAN.test(credentialPlan)
    ? credentialPlan
    : planType
}

// The credential names the plan it named at confirmation, or the same Max without its tier. A tier
// it names now and did not then can be another tier than the confirmed one, so the credential's shows.
function isSamePlan(atConfirmation: string | undefined, now: string | undefined): boolean {
  if (atConfirmation === now) {
    return true
  }
  return Boolean(
    atConfirmation && MAX_TIER_PLAN.test(atConfirmation) && now?.toLowerCase() === 'max'
  )
}

/** Returns the last plan Claude's OAuth profile confirmed for this token or its login; when that is missing or older than a day, starts one background lookup. The usage path never waits on it. */
export function readClaudeProfilePlanType(
  token: string,
  account?: ClaudeUsageAccount,
  credentialPlan?: string,
  signal?: AbortSignal,
  shouldSkip?: () => boolean,
  refreshTokenHash?: string
): string | undefined {
  const digest = createHash('sha256').update(token).digest('hex')
  const now = Date.now()
  const ownPlan = planByTokenDigest.get(digest)
  // Within a day, the confirmed plan shows unless the credential now names another plan than at
  // confirmation: then the plan changed since, and it is looked up again without waiting the day.
  if (ownPlan && ownPlan.expiresAt > now && isSamePlan(ownPlan.credentialPlan, credentialPlan)) {
    return planForCredential(ownPlan.planType, credentialPlan)
  }
  const kept =
    ownPlan ?? (refreshTokenHash ? planByRefreshTokenHash.get(refreshTokenHash) : undefined)
  // Carried or past a day, a plan confirmed while the credential named another one predates a
  // plan change: the credential's plan shows until a lookup confirms the new one.
  const plan =
    kept && isSamePlan(kept.credentialPlan, credentialPlan)
      ? planForCredential(kept.planType, credentialPlan)
      : undefined
  if (
    signal?.aborted ||
    lookupsInFlight.has(digest) ||
    (retryAfterByTokenDigest.get(digest) ?? 0) > now
  ) {
    return plan
  }
  const lookupOrder = ++lookupsStarted
  const lookup = lookupProfilePlan(token, account, signal, shouldSkip)
    .then((planType) =>
      rememberPlan(digest, refreshTokenHash, planType, credentialPlan, Date.now(), lookupOrder)
    )
    .finally(() => lookupsInFlight.delete(digest))
  lookupsInFlight.set(digest, lookup)
  return plan
}

export function claudeProfilePlanLookupsForTest(): Promise<unknown> {
  return Promise.all(lookupsInFlight.values())
}

export function clearClaudeProfilePlanCacheForTest(): void {
  planByTokenDigest.clear()
  planByRefreshTokenHash.clear()
  retryAfterByTokenDigest.clear()
  lookupsInFlight.clear()
  answeredLookupByRefreshTokenHash.clear()
}
