import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  CLAUDE_ORG_UUID_REGEX,
  CLAUDE_RESET_GRANT_ID_REGEX,
  CLAUDE_RESET_REQUEST_ID_REGEX,
  getClaudeResetOffers,
  type ClaudeRateLimitResetOutcome
} from '../../../../shared/agent-usage/rate-limits/claude-reset-grants'
import type {
  ClaudeRateLimitResetResult,
  ProviderRateLimits,
  RateLimitRuntimeTarget,
  RateLimitState
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isSameUsageSlot } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import type { ClaudeRuntimeAuthPreparation } from '../../../claude-accounts/runtime-auth/runtime-auth-types'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { readUserClaudeConfigDir } from '../../../claude-accounts/profiles/claude-profile-paths'
import {
  claudeStateFileAsync,
  readClaudeFolderLoginAsync
} from '../../../claude-accounts/sign-in/claude-account-folder'
import {
  readClaudeOAuthCredentials,
  resolveClaudeOAuthCredentialReadOptions
} from './claude-oauth-credentials'
import { requestClaudeOAuthEndpoint, type ClaudeUsageAccount } from './claude-oauth-usage-request'

const CLAUDE_RESET_PROGRAM = 'cedar_ember'
const CLAUDE_RESET_CLAIM_TIMEOUT_MS = 25_000

const rawClaimResponseSchema = lazyZodSchema(() =>
  z.object({
    result: z.enum([
      'reset',
      'already_used',
      'not_limited',
      'cooldown',
      'ineligible',
      'unavailable'
    ]),
    reason: z.string().nullable().optional().catch(null)
  })
)

const DIRECT_OUTCOMES = {
  reset: 'reset',
  already_used: 'alreadyUsed',
  not_limited: 'notLimited',
  cooldown: 'cooldown',
  ineligible: 'ineligible'
} as const satisfies Record<string, ClaudeRateLimitResetOutcome>

const UNAVAILABLE_REASONS: Record<string, ClaudeRateLimitResetOutcome> = {
  not_next_grant: 'notNext',
  expired: 'expired',
  paused: 'unavailable',
  unknown_grant: 'unavailable'
}

/** Reads the org UUID strictly from the token's own login folder; never falls back to System default for a managed account. */
export async function resolveClaudeOrganizationUuid(
  auth: ClaudeRuntimeAuthPreparation | undefined
): Promise<string | null> {
  if (!auth || auth.runtime === 'wsl') {
    return null
  }
  const configDir =
    auth.provenance === 'system'
      ? (getClaudeProfileRouter()?.userConfigDir() ?? readUserClaudeConfigDir(process.env))
      : auth.envPatch.CLAUDE_CONFIG_DIR
  if (auth.provenance !== 'system' && !configDir) {
    return null
  }
  const orgUuid =
    (
      await readClaudeFolderLoginAsync(await claudeStateFileAsync(configDir))
    )?.organizationUuid?.trim() ?? null
  return orgUuid && CLAUDE_ORG_UUID_REGEX.test(orgUuid) ? orgUuid : null
}

function mapClaimResponseOutcome(raw: unknown): ClaudeRateLimitResetOutcome {
  const parsed = rawClaimResponseSchema.safeParse(raw)
  if (!parsed.success) {
    return 'unconfirmed'
  }
  const { result, reason } = parsed.data
  return result !== 'unavailable'
    ? DIRECT_OUTCOMES[result]
    : (reason && UNAVAILABLE_REASONS[reason]) || 'unconfirmed'
}

export async function claimClaudeResetGrant(args: {
  token: string
  organizationUuid: string
  grantId: string
  requestId: string
  signal?: AbortSignal
  shouldAbortBeforeSend?: () => boolean
  account?: ClaudeUsageAccount
}): Promise<ClaudeRateLimitResetOutcome> {
  if (!CLAUDE_ORG_UUID_REGEX.test(args.organizationUuid)) {
    return 'authError'
  }
  if (
    !CLAUDE_RESET_GRANT_ID_REGEX.test(args.grantId) ||
    !CLAUDE_RESET_REQUEST_ID_REGEX.test(args.requestId)
  ) {
    return 'failed'
  }
  if (args.signal?.aborted || args.shouldAbortBeforeSend?.()) {
    return 'staleOffer'
  }
  let dispatched = false
  try {
    const response = await requestClaudeOAuthEndpoint(
      `https://api.anthropic.com/api/organizations/${args.organizationUuid}/reset_rate_limits`,
      args.token,
      {
        method: 'POST',
        body: JSON.stringify({
          program: CLAUDE_RESET_PROGRAM,
          grant_id: args.grantId,
          request_id: args.requestId
        }),
        timeoutMs: CLAUDE_RESET_CLAIM_TIMEOUT_MS,
        shouldAbortBeforeSend: args.shouldAbortBeforeSend,
        onBeforeDispatch: () => {
          dispatched = true
        }
      },
      args.signal,
      args.account
    )
    if (response.status === 401 || response.status === 403) {
      return 'authError'
    }
    if (response.status === 429) {
      return 'rateLimited'
    }
    return response.ok ? mapClaimResponseOutcome(await response.json().catch(() => null)) : 'failed'
  } catch (error) {
    if (dispatched) {
      return 'unconfirmed'
    }
    return error instanceof DOMException &&
      error.name === 'AbortError' &&
      (args.signal?.aborted || args.shouldAbortBeforeSend?.())
      ? 'staleOffer'
      : 'failed'
  }
}

function isOfferValid(
  reading: ProviderRateLimits | null,
  grantId: string,
  auth: ClaudeRuntimeAuthPreparation
): boolean {
  const slot = reading?.usageMetadata?.readingAccount ?? reading?.usageMetadata?.attemptedAccount
  return Boolean(
    reading &&
    reading.status !== 'unavailable' &&
    (!slot || !auth.readingAccount || isSameUsageSlot(slot, auth.readingAccount)) &&
    getClaudeResetOffers(reading).some((offer) => offer.grantId === grantId)
  )
}

export async function executeClaudeResetGrant(args: {
  accountId: string | null
  grantId: string
  requestId: string
  signal: AbortSignal
  isStale: () => boolean
  isStopped: () => boolean
  getClaudeFetchTarget: () => RateLimitRuntimeTarget
  resolveAuthPreparation: () => Promise<ClaudeRuntimeAuthPreparation | undefined> | undefined
  getCurrentReading: () => ProviderRateLimits | null
  getNetworkProxySettings: () => NetworkProxySettings | undefined
  refreshClaude: () => Promise<void>
  invalidateChargedAccountCache: () => void
  getState: () => Promise<RateLimitState>
}): Promise<ClaudeRateLimitResetResult> {
  if (args.getClaudeFetchTarget().runtime !== 'host') {
    return { outcome: 'staleOffer' }
  }
  if (
    !CLAUDE_RESET_GRANT_ID_REGEX.test(args.grantId) ||
    !CLAUDE_RESET_REQUEST_ID_REGEX.test(args.requestId)
  ) {
    throw new Error('Invalid Claude reset request.')
  }
  if (args.isStale()) {
    return { outcome: 'staleOffer' }
  }
  const auth = await args.resolveAuthPreparation()
  if (args.isStale()) {
    return { outcome: 'staleOffer' }
  }
  if (!auth || auth.runtime === 'wsl' || auth.usageError) {
    return { outcome: 'authError' }
  }
  const staleOffer = () =>
    args.isStale() || !isOfferValid(args.getCurrentReading(), args.grantId, auth)
  if (staleOffer()) {
    return { outcome: 'staleOffer' }
  }
  const [credentials, organizationUuid] = await Promise.all([
    readClaudeOAuthCredentials(resolveClaudeOAuthCredentialReadOptions(auth)),
    resolveClaudeOrganizationUuid(auth)
  ])
  if (staleOffer()) {
    return { outcome: 'staleOffer' }
  }
  if (!credentials.token || !organizationUuid) {
    return { outcome: 'authError' }
  }
  const outcome = await claimClaudeResetGrant({
    token: credentials.token,
    organizationUuid,
    grantId: args.grantId,
    requestId: args.requestId,
    signal: args.signal,
    shouldAbortBeforeSend: staleOffer,
    account: { configDir: auth.configDir, networkProxySettings: args.getNetworkProxySettings() }
  })
  if (outcome === 'staleOffer' || args.isStopped()) {
    return { outcome }
  }
  if (args.isStale()) {
    // Active account changed after dispatch: drop its stale cached reading and avoid polling the new one.
    if (outcome !== 'rateLimited') {
      args.invalidateChargedAccountCache()
    }
    return { outcome }
  }
  if (outcome !== 'rateLimited') {
    await args.refreshClaude().catch(() => {})
  }
  return { outcome, state: await args.getState() }
}
