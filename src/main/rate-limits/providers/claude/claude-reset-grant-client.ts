import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  CLAUDE_ORG_UUID_REGEX,
  CLAUDE_RESET_GRANT_ID_REGEX,
  CLAUDE_RESET_REQUEST_ID_REGEX,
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
    result: z
      .enum(['reset', 'already_used', 'not_limited', 'cooldown', 'ineligible', 'unavailable'])
      .catch('unavailable'),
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

const UNAVAILABLE_REASON_OUTCOMES: Record<string, ClaudeRateLimitResetOutcome> = {
  not_next_grant: 'notNext',
  expired: 'expired',
  paused: 'unavailable',
  unknown_grant: 'unavailable'
}

/** Reads the org UUID strictly from the token's own login folder; never falls back to System default for a managed account. */
export async function resolveClaudeOrganizationUuid(
  authPreparation: ClaudeRuntimeAuthPreparation | undefined
): Promise<string | null> {
  if (!authPreparation || authPreparation.runtime === 'wsl') {
    return null
  }
  const configDir =
    authPreparation.provenance === 'system'
      ? (getClaudeProfileRouter()?.userConfigDir() ?? readUserClaudeConfigDir(process.env))
      : authPreparation.envPatch.CLAUDE_CONFIG_DIR
  if (authPreparation.provenance !== 'system' && !configDir) {
    return null
  }
  const login = await readClaudeFolderLoginAsync(await claudeStateFileAsync(configDir))
  const orgUuid = login?.organizationUuid?.trim() ?? null
  return orgUuid && CLAUDE_ORG_UUID_REGEX.test(orgUuid) ? orgUuid : null
}

function mapClaimResponseOutcome(raw: unknown): ClaudeRateLimitResetOutcome {
  const parsed = rawClaimResponseSchema.safeParse(raw)
  if (!parsed.success) {
    return 'unconfirmed'
  }
  const { result, reason } = parsed.data
  if (result !== 'unavailable') {
    return DIRECT_OUTCOMES[result]
  }
  return (reason && UNAVAILABLE_REASON_OUTCOMES[reason]) || 'unconfirmed'
}

export async function claimClaudeResetGrant(args: {
  token: string
  organizationUuid: string
  grantId: string
  requestId: string
  signal?: AbortSignal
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
        timeoutMs: CLAUDE_RESET_CLAIM_TIMEOUT_MS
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
  } catch {
    return 'failed'
  }
}

export async function executeClaudeResetGrant(args: {
  accountId: string | null
  grantId: string
  requestId: string
  readSelectedAccountId: () => string | null
  getClaudeFetchTarget: () => RateLimitRuntimeTarget
  resolveAuthPreparation: () => Promise<ClaudeRuntimeAuthPreparation | undefined> | undefined
  getCurrentReading: () => ProviderRateLimits | null
  getNetworkProxySettings: () => NetworkProxySettings | undefined
  refreshClaude: () => Promise<void>
  getState: () => Promise<RateLimitState>
}): Promise<ClaudeRateLimitResetResult> {
  if (args.getClaudeFetchTarget().runtime !== 'host') {
    throw new Error('Claude resets are not supported in WSL yet.')
  }
  if (
    !CLAUDE_RESET_GRANT_ID_REGEX.test(args.grantId) ||
    !CLAUDE_RESET_REQUEST_ID_REGEX.test(args.requestId)
  ) {
    throw new Error('Invalid Claude reset request.')
  }
  if (args.accountId !== args.readSelectedAccountId()) {
    return { outcome: 'staleOffer', state: await args.getState() }
  }
  const authPreparation = await args.resolveAuthPreparation()
  if (!authPreparation || authPreparation.runtime === 'wsl' || authPreparation.usageError) {
    return { outcome: 'authError', state: await args.getState() }
  }
  const current = args.getCurrentReading()
  const currentSlot =
    current?.usageMetadata?.readingAccount ?? current?.usageMetadata?.attemptedAccount
  if (
    !current ||
    current.status === 'unavailable' ||
    !current.claudeResetGrants?.grants.some((grant) => grant.id === args.grantId) ||
    (currentSlot &&
      authPreparation.readingAccount &&
      !isSameUsageSlot(currentSlot, authPreparation.readingAccount))
  ) {
    return { outcome: 'staleOffer', state: await args.getState() }
  }
  const [credentials, organizationUuid] = await Promise.all([
    readClaudeOAuthCredentials(resolveClaudeOAuthCredentialReadOptions(authPreparation)),
    resolveClaudeOrganizationUuid(authPreparation)
  ])
  if (
    args.getClaudeFetchTarget().runtime !== 'host' ||
    args.accountId !== args.readSelectedAccountId()
  ) {
    return { outcome: 'staleOffer', state: await args.getState() }
  }
  if (!credentials.token || !organizationUuid) {
    return { outcome: 'authError', state: await args.getState() }
  }
  const outcome = await claimClaudeResetGrant({
    token: credentials.token,
    organizationUuid,
    grantId: args.grantId,
    requestId: args.requestId,
    account: {
      configDir: authPreparation.configDir,
      networkProxySettings: args.getNetworkProxySettings()
    }
  })
  if (outcome !== 'rateLimited') {
    await args.refreshClaude().catch(() => {})
  }
  return { outcome, state: await args.getState() }
}
