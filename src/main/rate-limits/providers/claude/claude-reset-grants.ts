import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  CLAUDE_RESET_GRANT_ID_REGEX,
  CLAUDE_RESET_LIMIT_TYPES,
  type ClaudeResetGrant,
  type ClaudeResetGrantKind,
  type ClaudeResetGrantsState,
  type ClaudeResetLimitType
} from '../../../../shared/agent-usage/rate-limits/claude-reset-grants'
import { requestClaudeOAuthEndpoint, type ClaudeUsageAccount } from './claude-oauth-usage-request'
import { parseUsageRetryAfterMs } from '../usage-retry-after'

const CLAUDE_RESET_GRANTS_URL =
  'https://api.anthropic.com/api/oauth/usage?cedar_ember=1&skip_spend=1'
const MAX_PARSED_GRANTS = 64
const MAX_LIMIT_ENTRIES = 32
const DEFAULT_GRANT_429_BACKOFF_MS = 60_000
const MAX_BACKOFF_SCOPES = 64
const grantRetryUntilByScope = new Map<string, number>()
let overflowGrantRetryUntil = 0

export function clearClaudeResetGrantBackoffForTests(): void {
  grantRetryUntilByScope.clear()
  overflowGrantRetryUntil = 0
}

function recordGrantRetryBackoff(scopeKey: string, retryAfterMs: number, now: number): void {
  const until = now + retryAfterMs
  if (!grantRetryUntilByScope.has(scopeKey) && grantRetryUntilByScope.size >= MAX_BACKOFF_SCOPES) {
    for (const [k, existingUntil] of grantRetryUntilByScope) {
      if (existingUntil <= now) {
        grantRetryUntilByScope.delete(k)
      }
    }
    // Never evict an unexpired cooldown; hold overflow scopes under a shared ceiling until expiry.
    if (grantRetryUntilByScope.size >= MAX_BACKOFF_SCOPES) {
      overflowGrantRetryUntil = Math.max(overflowGrantRetryUntil, until)
      return
    }
  }
  grantRetryUntilByScope.set(scopeKey, Math.max(grantRetryUntilByScope.get(scopeKey) ?? 0, until))
}

const KNOWN_LIMIT_TYPES: ReadonlySet<string> = new Set(CLAUDE_RESET_LIMIT_TYPES)

function isClaudeResetLimitType(value: unknown): value is ClaudeResetLimitType {
  return typeof value === 'string' && KNOWN_LIMIT_TYPES.has(value)
}

function parseLimitList(raw: unknown): ClaudeResetLimitType[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const seen = new Set<ClaudeResetLimitType>()
  const limit = Math.min(raw.length, MAX_LIMIT_ENTRIES)
  for (let i = 0; i < limit; i += 1) {
    const value = raw[i]
    if (isClaudeResetLimitType(value)) {
      seen.add(value)
    }
  }
  return [...seen]
}

const rawGrantSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().regex(CLAUDE_RESET_GRANT_ID_REGEX),
    resets_left: z.number().int().min(0),
    ends_at: z.string().nullable().optional().catch(null),
    paused: z.boolean().catch(false),
    usable_now: z.boolean().catch(false),
    type: z.enum(['session', 'weekly', 'full']).optional().catch(undefined),
    gives_back_weekly: z.boolean().catch(false)
  })
)

function deriveGrantKind(grant: {
  gives_back_weekly: boolean
  type?: 'session' | 'weekly' | 'full'
  clears: ClaudeResetLimitType[]
}): ClaudeResetGrantKind {
  if (grant.gives_back_weekly) {
    return 'fable'
  }
  if (grant.type) {
    return grant.type
  }
  const hasFiveHour = grant.clears.includes('five_hour')
  const hasOther = grant.clears.some((limit) => limit !== 'five_hour')
  return hasFiveHour && !hasOther ? 'session' : hasOther && !hasFiveHour ? 'weekly' : 'full'
}

export function parseClaudeResetGrants(
  raw: unknown,
  now = Date.now()
): ClaudeResetGrantsState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  if (!('eligible' in raw) || raw.eligible !== true) {
    return null
  }
  const rawGrants = 'grants' in raw && Array.isArray(raw.grants) ? raw.grants : []
  const grants: ClaudeResetGrant[] = []
  const count = Math.min(rawGrants.length, MAX_PARSED_GRANTS)
  for (let i = 0; i < count; i += 1) {
    const item = rawGrants[i]
    const parsed = rawGrantSchema.safeParse(item)
    if (!parsed.success) {
      continue
    }
    const g = parsed.data
    const parsedEnds = g.ends_at ? Date.parse(g.ends_at) : Number.NaN
    const endsAt = Number.isFinite(parsedEnds) ? parsedEnds : null
    if (!g.usable_now || g.paused || g.resets_left <= 0 || (endsAt !== null && endsAt <= now)) {
      continue
    }
    const clears =
      item && typeof item === 'object' && 'clears' in item ? parseLimitList(item.clears) : []
    grants.push({
      id: g.id,
      kind: deriveGrantKind({ ...g, clears }),
      resetsLeft: g.resets_left,
      endsAt,
      clears
    })
  }
  if (grants.length === 0) {
    return null
  }
  const rawNextId =
    'next_grant_id' in raw && typeof raw.next_grant_id === 'string' ? raw.next_grant_id : null
  const nextGrantId =
    rawNextId &&
    CLAUDE_RESET_GRANT_ID_REGEX.test(rawNextId) &&
    grants.some((g) => g.id === rawNextId)
      ? rawNextId
      : null
  return {
    grants,
    exhausted: 'exhausted' in raw ? parseLimitList(raw.exhausted) : [],
    ...(nextGrantId ? { nextGrantId } : {})
  }
}

export async function fetchClaudeResetGrants(
  token: string,
  signal?: AbortSignal,
  account?: ClaudeUsageAccount
): Promise<ClaudeResetGrantsState | null> {
  if (signal?.aborted) {
    return null
  }
  const scopeKey = account?.configDir || 'default'
  const now = Date.now()
  if (overflowGrantRetryUntil > now && !grantRetryUntilByScope.has(scopeKey)) {
    return null
  }
  const retryUntil = grantRetryUntilByScope.get(scopeKey)
  if (retryUntil !== undefined) {
    if (retryUntil > now) {
      return null
    }
    grantRetryUntilByScope.delete(scopeKey)
  }
  try {
    const response = await requestClaudeOAuthEndpoint(
      CLAUDE_RESET_GRANTS_URL,
      token,
      { method: 'GET' },
      signal,
      account
    )
    if (response.status === 429) {
      const retryAfterMs =
        parseUsageRetryAfterMs(response.headers.get('retry-after')) ?? DEFAULT_GRANT_429_BACKOFF_MS
      recordGrantRetryBackoff(scopeKey, retryAfterMs, Date.now())
      return null
    }
    if (!response.ok || signal?.aborted) {
      return null
    }
    if ((grantRetryUntilByScope.get(scopeKey) ?? 0) <= now) {
      grantRetryUntilByScope.delete(scopeKey)
    }
    const body: unknown = await response.json()
    return body && typeof body === 'object' && !Array.isArray(body) && 'cedar_ember' in body
      ? parseClaudeResetGrants(body.cedar_ember)
      : null
  } catch {
    return null
  }
}
