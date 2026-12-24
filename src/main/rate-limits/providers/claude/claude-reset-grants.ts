import {
  CLAUDE_RESET_GRANT_ID_REGEX,
  CLAUDE_RESET_LIMIT_TYPES,
  type ClaudeResetGrant,
  type ClaudeResetGrantKind,
  type ClaudeResetGrantsState,
  type ClaudeResetLimitType
} from '../../../../shared/agent-usage/rate-limits/claude-reset-grants'
import { probeRecentClaudeCliVersion } from '../../../claude/cli-capabilities/claude-hook-event-versions'
import { resolveClaudeCommandAsync } from '../../../codex-cli/command'
import { createOAuthUsageError } from './claude-oauth-usage-error'
import {
  PROXY_NOT_SETTLED,
  requestClaudeOAuthEndpoint,
  type ClaudeUsageAccount
} from './claude-oauth-usage-request'
import {
  clearClaudeUsageAdmissionForTests,
  type ClaudeDispatchHooks
} from './claude-usage-admission'
import * as H from './claude-usage-holds'

export { isClaudeResetGrantEligible } from './claude-usage-holds'

const CLAUDE_RESET_GRANTS_URL =
  'https://api.anthropic.com/api/oauth/usage?cedar_ember=1&skip_spend=1'
const MAX_PARSED_GRANTS = 64
const MAX_LIMIT_ENTRIES = 32
const KNOWN_LIMIT_TYPES = new Map(CLAUDE_RESET_LIMIT_TYPES.map((t) => [t, t]))

const KNOWN_CLAUDE_RESET_REASONS = new Set([
  'surface',
  'cli_version',
  'plan_ineligible',
  'not_eligible',
  'ineligible',
  'cooldown',
  'not_limited',
  'already_used',
  'not_next_grant',
  'expired',
  'paused',
  'unknown_grant',
  'unavailable',
  'reset_unconfirmed',
  'org_disabled',
  'feature_disabled',
  'rate_limited'
])

export function sanitizeClaudeResetReason(raw: unknown): string {
  if (typeof raw !== 'string') {
    return 'unknown'
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    return 'unknown'
  }
  return KNOWN_CLAUDE_RESET_REASONS.has(trimmed) ? trimmed : 'other'
}

export function claudeResetGrantUserAgent(version: string): string {
  return `claude-cli/${version} (external, cli)`
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T | null> {
  if (!signal) {
    return promise
  }
  if (signal.aborted) {
    return Promise.resolve(null)
  }
  return new Promise<T | null>((resolve) => {
    const onAbort = (): void => resolve(null)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve(null)
      }
    )
  })
}

/** Reuses the per-host cached Claude CLI version probe; returns null when unknown. */
export async function resolveClaudeResetGrantUserAgent(
  cliVersion?: string | null,
  signal?: AbortSignal
): Promise<string | null> {
  const version =
    cliVersion !== undefined
      ? cliVersion?.trim() || null
      : await raceWithAbort(
          resolveClaudeCommandAsync()
            .then((command) => probeRecentClaudeCliVersion(command))
            .catch(() => null),
          signal
        )
  return version ? claudeResetGrantUserAgent(version) : null
}

export function clearClaudeResetGrantBackoffForTests(): void {
  clearClaudeUsageAdmissionForTests()
}
function parseLimitList(raw: unknown): ClaudeResetLimitType[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const seen = new Set<ClaudeResetLimitType>()
  for (let i = 0, limit = Math.min(raw.length, MAX_LIMIT_ENTRIES); i < limit; i += 1) {
    const v = typeof raw[i] === 'string' ? KNOWN_LIMIT_TYPES.get(raw[i]) : undefined
    if (v) {
      seen.add(v)
    }
  }
  return [...seen]
}
function parseSingleGrant(item: unknown, now: number): ClaudeResetGrant | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    return null
  }
  const id = 'id' in item && typeof item.id === 'string' ? item.id : null
  const resetsLeft =
    'resets_left' in item && typeof item.resets_left === 'number' ? item.resets_left : -1
  if (
    !id ||
    !CLAUDE_RESET_GRANT_ID_REGEX.test(id) ||
    !Number.isInteger(resetsLeft) ||
    resetsLeft <= 0 ||
    !('usable_now' in item && item.usable_now === true) ||
    ('paused' in item && item.paused === true)
  ) {
    return null
  }
  const rawEnds =
    'ends_at' in item && typeof item.ends_at === 'string' ? Date.parse(item.ends_at) : Number.NaN
  const endsAt = Number.isFinite(rawEnds) ? rawEnds : null
  if (endsAt !== null && endsAt <= now) {
    return null
  }
  const clears = 'clears' in item ? parseLimitList(item.clears) : []
  const rawType = 'type' in item ? item.type : undefined
  const hasFiveHour = clears.includes('five_hour')
  const hasOther = clears.some((l) => l !== 'five_hour')
  const kind: ClaudeResetGrantKind =
    'gives_back_weekly' in item && item.gives_back_weekly === true
      ? 'fable'
      : rawType === 'session' || rawType === 'weekly' || rawType === 'full'
        ? rawType
        : hasFiveHour && !hasOther
          ? 'session'
          : hasOther && !hasFiveHour
            ? 'weekly'
            : 'full'
  return { id, kind, resetsLeft, endsAt, clears }
}
export function parseClaudeResetGrants(
  raw: unknown,
  now = Date.now()
): ClaudeResetGrantsState | null {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    !('eligible' in raw) ||
    raw.eligible !== true
  ) {
    return null
  }
  const rawGrants = 'grants' in raw && Array.isArray(raw.grants) ? raw.grants : []
  const grants: ClaudeResetGrant[] = []
  for (let i = 0, count = Math.min(rawGrants.length, MAX_PARSED_GRANTS); i < count; i += 1) {
    const grant = parseSingleGrant(rawGrants[i], now)
    if (grant) {
      grants.push(grant)
    }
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
  const atLimit = 'at_limit' in raw && raw.at_limit === true
  return {
    grants,
    exhausted: 'exhausted' in raw ? parseLimitList(raw.exhausted) : [],
    ...(atLimit ? { atLimit: true } : {}),
    ...(nextGrantId ? { nextGrantId } : {})
  }
}

export async function fetchClaudeResetGrants(
  token: string,
  signal?: AbortSignal,
  account?: ClaudeUsageAccount,
  cliVersion?: string | null,
  hooks?: ClaudeDispatchHooks & { onCacheable?: () => void; onSkipped?: () => void }
): Promise<ClaudeResetGrantsState | null> {
  const homeKey = H.resolveClaudeUsageHomeKey({ configDir: account?.configDir })
  if (signal?.aborted || (!hooks && H.checkClaudeRateLimitHold(homeKey))) {
    return null
  }
  const userAgent = await resolveClaudeResetGrantUserAgent(cliVersion, signal)
  if (signal?.aborted) {
    return null
  }
  if (!userAgent) {
    hooks?.onSkipped?.()
    console.warn('[claude-reset-grants] skipped read: Claude CLI version unknown')
    return null
  }
  try {
    const response = await requestClaudeOAuthEndpoint(
      CLAUDE_RESET_GRANTS_URL,
      token,
      { method: 'GET', userAgent, checkBeforeSend: hooks?.onBeforeDispatch },
      signal,
      account
    )
    if (!response.ok) {
      const s = response.status
      const onErr = hooks?.onHttpErrorResponse(response)
      const deny = [429, 401, 403, 400].includes(s)
      await (onErr && deny
        ? createOAuthUsageError(response).then(onErr, () => {})
        : !hooks && deny
          ? H.recordClaudeResponseDenial(homeKey, H.hashClaudeUsageToken(token), 'grant', response)
          : response.body?.cancel().catch(() => {}))
      if (!signal?.aborted) {
        console.warn(`[claude-reset-grants] ${s === 429 ? 'read rate-limited' : 'read failed'}`, {
          status: s
        })
      }
      return null
    }
    if (signal?.aborted) {
      return null
    }
    const body: unknown = await response.json()
    if (!body || typeof body !== 'object' || Array.isArray(body) || !('cedar_ember' in body)) {
      console.warn('[claude-reset-grants] read failed: missing cedar_ember payload')
      return null
    }
    const block = body.cedar_ember
    hooks?.onCacheable?.()
    if (
      block &&
      typeof block === 'object' &&
      !Array.isArray(block) &&
      'eligible' in block &&
      block.eligible !== true
    ) {
      const reason = sanitizeClaudeResetReason(
        'ineligible_reason' in block ? block.ineligible_reason : undefined
      )
      console.warn('[claude-reset-grants] read ineligible', { reason })
      return null
    }
    return parseClaudeResetGrants(block)
  } catch (error) {
    if (error instanceof H.ClaudeAdmissionHeldError) {
      throw error
    }
    if (error instanceof Error && error.name === PROXY_NOT_SETTLED) {
      hooks?.onSkipped?.()
      console.warn('[claude-reset-grants] skipped read: usage proxy unavailable')
      return null
    }
    if (!signal?.aborted) {
      console.warn('[claude-reset-grants] read failed', {
        error: error instanceof Error ? error.name : 'unknown'
      })
    }
    return null
  }
}
