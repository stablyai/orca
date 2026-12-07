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
const DEFAULT_GRANT_429_BACKOFF_MS = 60_000
const MAX_BACKOFF_SCOPES = 64
const grantRetryUntilByScope = new Map<string, number>()

export function clearClaudeResetGrantBackoffForTests(): void {
  grantRetryUntilByScope.clear()
}

function recordGrantRetryBackoff(scopeKey: string, retryAfterMs: number, now: number): void {
  if (grantRetryUntilByScope.size >= MAX_BACKOFF_SCOPES) {
    for (const [k, until] of grantRetryUntilByScope) {
      if (until <= now) {
        grantRetryUntilByScope.delete(k)
      }
    }
    const oldest =
      grantRetryUntilByScope.size >= MAX_BACKOFF_SCOPES
        ? grantRetryUntilByScope.keys().next().value
        : undefined
    if (oldest !== undefined) {
      grantRetryUntilByScope.delete(oldest)
    }
  }
  grantRetryUntilByScope.set(scopeKey, now + retryAfterMs)
}

const KNOWN_LIMIT_TYPES: ReadonlySet<string> = new Set(CLAUDE_RESET_LIMIT_TYPES)
const isKnownLimitType = (v: unknown): v is ClaudeResetLimitType =>
  typeof v === 'string' && KNOWN_LIMIT_TYPES.has(v)

const limitListSchema = lazyZodSchema(() =>
  z
    .array(z.unknown())
    .catch([])
    .transform((items) => items.filter(isKnownLimitType))
)
const rawGrantSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().regex(CLAUDE_RESET_GRANT_ID_REGEX),
    resets_left: z.number().int().min(0),
    ends_at: z.string().nullable().optional().catch(null),
    clears: limitListSchema,
    paused: z.boolean().catch(false),
    usable_now: z.boolean().catch(false),
    type: z.enum(['session', 'weekly', 'full']).optional().catch(undefined),
    gives_back_weekly: z.boolean().catch(false)
  })
)
const rawGrantsBlockSchema = lazyZodSchema(() =>
  z.object({
    eligible: z.boolean(),
    exhausted: limitListSchema.optional(),
    grants: z.array(z.unknown()).optional().catch(undefined),
    next_grant_id: z.string().regex(CLAUDE_RESET_GRANT_ID_REGEX).nullable().optional().catch(null)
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
  const block = raw ? rawGrantsBlockSchema.safeParse(raw) : null
  if (!block?.success || !block.data.eligible) {
    return null
  }
  const grants: ClaudeResetGrant[] = []
  for (const item of (block.data.grants ?? []).slice(0, MAX_PARSED_GRANTS)) {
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
    grants.push({
      id: g.id,
      kind: deriveGrantKind(g),
      resetsLeft: g.resets_left,
      endsAt,
      clears: g.clears
    })
  }
  if (grants.length === 0) {
    return null
  }
  const nextGrantId =
    block.data.next_grant_id && grants.some((g) => g.id === block.data.next_grant_id)
      ? block.data.next_grant_id
      : null
  return { grants, exhausted: block.data.exhausted ?? [], ...(nextGrantId ? { nextGrantId } : {}) }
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
  const retryUntil = grantRetryUntilByScope.get(scopeKey)
  if (retryUntil !== undefined) {
    if (retryUntil > Date.now()) {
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
    grantRetryUntilByScope.delete(scopeKey)
    const body: unknown = await response.json()
    return body && typeof body === 'object' && !Array.isArray(body) && 'cedar_ember' in body
      ? parseClaudeResetGrants(body.cedar_ember)
      : null
  } catch {
    return null
  }
}
