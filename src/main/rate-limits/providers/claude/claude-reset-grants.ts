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

const CLAUDE_RESET_GRANTS_URL =
  'https://api.anthropic.com/api/oauth/usage?cedar_ember=1&skip_spend=1'

const KNOWN_LIMIT_TYPES: ReadonlySet<string> = new Set(CLAUDE_RESET_LIMIT_TYPES)

function isKnownLimitType(value: unknown): value is ClaudeResetLimitType {
  return typeof value === 'string' && KNOWN_LIMIT_TYPES.has(value)
}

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

function parseTimestampMs(raw: string | null | undefined): number | null {
  if (!raw) {
    return null
  }
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : null
}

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
  if (raw === null || raw === undefined) {
    return null
  }
  const block = rawGrantsBlockSchema.safeParse(raw)
  if (!block.success || !block.data.eligible) {
    return null
  }
  const grants: ClaudeResetGrant[] = []
  for (const item of block.data.grants ?? []) {
    const parsed = rawGrantSchema.safeParse(item)
    if (!parsed.success) {
      continue
    }
    const grant = parsed.data
    if (!grant.usable_now || grant.paused || grant.resets_left <= 0) {
      continue
    }
    const endsAt = parseTimestampMs(grant.ends_at)
    if (endsAt !== null && endsAt <= now) {
      continue
    }
    grants.push({
      id: grant.id,
      kind: deriveGrantKind(grant),
      resetsLeft: grant.resets_left,
      endsAt,
      clears: grant.clears
    })
  }
  if (grants.length === 0) {
    return null
  }
  const nextGrantId =
    block.data.next_grant_id && grants.some((grant) => grant.id === block.data.next_grant_id)
      ? block.data.next_grant_id
      : null
  return {
    grants,
    exhausted: block.data.exhausted ?? [],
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
  try {
    const response = await requestClaudeOAuthEndpoint(
      CLAUDE_RESET_GRANTS_URL,
      token,
      { method: 'GET' },
      signal,
      account
    )
    if (!response.ok || signal?.aborted) {
      return null
    }
    const body: unknown = await response.json()
    if (!body || typeof body !== 'object' || Array.isArray(body) || !('cedar_ember' in body)) {
      return null
    }
    return parseClaudeResetGrants(body.cedar_ember)
  } catch {
    return null
  }
}
