import { createHash } from 'node:crypto'
import { readClaudePlanType } from './claude-oauth-credentials'
import { requestClaudeOAuthEndpoint, type ClaudeUsageAccount } from './claude-oauth-usage-request'

const OAUTH_PROFILE_URL = 'https://api.anthropic.com/api/oauth/profile'
const PROFILE_TIMEOUT_MS = 5_000
const PROFILE_TTL_MS = 24 * 60 * 60 * 1000
const FAILED_PROFILE_RETRY_MS = 10 * 60 * 1000
const MAX_CACHED_PROFILES = 64
// An unrecognised organization type must not displace the plan stored beside the token.
const KNOWN_PROFILE_PLAN = /^(pro|team|enterprise|max(_\d+x)?)$/i

type CachedPlan = { planType: string | undefined; expiresAt: number }
// Keyed by token digest: a re-login changes the token, so a stale plan is never reused.
const planByTokenDigest = new Map<string, CachedPlan>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function planFromProfile(data: unknown): string | undefined {
  const org = isRecord(data) && isRecord(data.organization) ? data.organization : undefined
  const orgType = typeof org?.organization_type === 'string' ? org.organization_type.trim() : ''
  const subscription = orgType.replace(/^claude_/i, '')
  const plan = readClaudePlanType(subscription, org?.rate_limit_tier)
  return plan && KNOWN_PROFILE_PLAN.test(plan) ? plan : undefined
}

/** The live plan from Claude's OAuth profile, which stays correct after an upgrade that the local credential file misses. */
export async function fetchClaudeProfilePlanType(
  token: string,
  signal?: AbortSignal,
  account?: ClaudeUsageAccount
): Promise<string | undefined> {
  const digest = createHash('sha256').update(token).digest('hex')
  const cached = planByTokenDigest.get(digest)
  const now = Date.now()
  if (cached && cached.expiresAt > now) {
    return cached.planType
  }
  let planType: string | undefined
  try {
    const response = await requestClaudeOAuthEndpoint(
      OAUTH_PROFILE_URL,
      token,
      { timeoutMs: PROFILE_TIMEOUT_MS, skipProxyBackoff: true },
      signal,
      account
    )
    if (response.ok) {
      planType = planFromProfile(await response.json())
    }
  } catch {
    // Any failure falls back to the plan Claude Code stored beside the token.
  }
  if (signal?.aborted) {
    return undefined
  }
  if (planByTokenDigest.size >= MAX_CACHED_PROFILES) {
    for (const key of planByTokenDigest.keys()) {
      planByTokenDigest.delete(key)
      break
    }
  }
  planByTokenDigest.set(digest, {
    planType,
    expiresAt: now + (planType ? PROFILE_TTL_MS : FAILED_PROFILE_RETRY_MS)
  })
  return planType
}

export function clearClaudeProfilePlanCacheForTest(): void {
  planByTokenDigest.clear()
}
