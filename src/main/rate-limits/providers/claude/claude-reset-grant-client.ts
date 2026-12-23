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
import { resolveClaudeResetGrantUserAgent, sanitizeClaudeResetReason } from './claude-reset-grants'
import * as A from './claude-usage-admission'
import * as H from './claude-usage-holds'

const CLAUDE_RESET_PROGRAM = 'cedar_ember'
const CLAUDE_RESET_CLAIM_TIMEOUT_MS = 25_000
const DIRECT_OUTCOMES: Record<string, ClaudeRateLimitResetOutcome> = {
  reset: 'reset',
  already_used: 'alreadyUsed',
  not_limited: 'notLimited',
  cooldown: 'cooldown',
  ineligible: 'ineligible'
}
const UNAVAILABLE_REASONS: Record<string, ClaudeRateLimitResetOutcome> = {
  not_next_grant: 'notNext',
  expired: 'expired',
  paused: 'unavailable',
  unknown_grant: 'unavailable'
}

/** Reads the org UUID strictly from the token's own login folder; never falls back to System default. */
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
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    !('result' in raw) ||
    typeof raw.result !== 'string'
  ) {
    return 'unconfirmed'
  }
  if (raw.result === 'unavailable') {
    const reason = 'reason' in raw && typeof raw.reason === 'string' ? raw.reason : null
    return reason && Object.hasOwn(UNAVAILABLE_REASONS, reason)
      ? UNAVAILABLE_REASONS[reason]
      : 'unconfirmed'
  }
  return Object.hasOwn(DIRECT_OUTCOMES, raw.result) ? DIRECT_OUTCOMES[raw.result] : 'unconfirmed'
}
export async function claimClaudeResetGrant(args: {
  token: string
  organizationUuid: string
  grantId: string
  requestId: string
  signal?: AbortSignal
  shouldAbortBeforeSend?: () => boolean
  account?: ClaudeUsageAccount
  cliVersion?: string | null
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
  const pre = A.reserveClaudeResetPostAdmission({ configDir: args.account?.configDir }, args.token)
  if (!pre.allowed) {
    return pre.outcome
  }
  let [dispatched, transportEntered] = [false, false]
  let resetSnapshot: A.ClaudeResetPostSnapshot | null = null
  const { homeKey, tokenDigest, release } = pre
  try {
    const userAgent = await resolveClaudeResetGrantUserAgent(args.cliVersion, args.signal)
    if (args.signal?.aborted || args.shouldAbortBeforeSend?.()) {
      return 'staleOffer'
    }
    if (!userAgent) {
      console.warn('[claude-reset-grants] redeem skipped: Claude CLI version unknown')
      return 'failed'
    }
    const response = await requestClaudeOAuthEndpoint(
      `https://api.anthropic.com/api/organizations/${args.organizationUuid}/reset_rate_limits`,
      args.token,
      {
        method: 'POST',
        userAgent,
        body: JSON.stringify({
          program: CLAUDE_RESET_PROGRAM,
          grant_id: args.grantId,
          request_id: args.requestId
        }),
        timeoutMs: CLAUDE_RESET_CLAIM_TIMEOUT_MS,
        shouldAbortBeforeSend: args.shouldAbortBeforeSend,
        checkBeforeSend: () =>
          void (
            H.assertClaudeEndpointAllowed(homeKey, tokenDigest, 'reset-post', true),
            (transportEntered = true)
          ),
        onBeforeDispatch: () =>
          void (
            (dispatched = true),
            (resetSnapshot = A.invalidateClaudeUsageCacheForReset(homeKey))
          )
      },
      args.signal,
      args.account
    )
    if (!response.ok) {
      const s = response.status
      const outcome: ClaudeRateLimitResetOutcome =
        s === 429 ? 'rateLimited' : s === 401 || s === 403 ? 'authError' : 'failed'
      await (outcome === 'failed'
        ? response.body?.cancel().catch(() => {})
        : H.recordClaudeResponseDenial(homeKey, tokenDigest, 'reset-post', response))
      const denyTok = s === 401 || s === 403 ? tokenDigest : undefined
      if (resetSnapshot && (s === 400 || denyTok)) {
        A.restoreClaudeBaseCacheAfterRefusedPost(resetSnapshot, denyTok)
      }
      console.warn('[claude-reset-grants] redeem failed', { status: s, outcome })
      return outcome
    }
    A.invalidateClaudeUsageCacheForReset(homeKey)
    const raw: unknown = await response.json().catch(() => null)
    const outcome = mapClaimResponseOutcome(raw)
    if (outcome !== 'reset') {
      const reason =
        raw && typeof raw === 'object' && !Array.isArray(raw) && 'reason' in raw
          ? sanitizeClaudeResetReason(raw.reason)
          : outcome
      console.warn('[claude-reset-grants] redeem did not reset', { outcome, reason })
    }
    return outcome
  } catch (error) {
    if (error instanceof H.ClaudeAdmissionHeldError) {
      return error.status === 429 ? 'rateLimited' : error.status === 400 ? 'failed' : 'authError'
    }
    const abortedPre =
      error instanceof DOMException &&
      error.name === 'AbortError' &&
      Boolean(args.signal?.aborted || args.shouldAbortBeforeSend?.())
    const proxyPre =
      error instanceof Error &&
      /^(?:Proxy settings are invalid|Unsupported proxy)/.test(error.message)
    const sent = dispatched || (transportEntered && !abortedPre && !proxyPre)
    void (sent && A.invalidateClaudeUsageCacheForReset(homeKey))
    const outcome = sent ? 'unconfirmed' : abortedPre ? 'staleOffer' : 'failed'
    if (outcome !== 'staleOffer') {
      console.warn('[claude-reset-grants] redeem failed', {
        outcome,
        error: error instanceof Error ? error.name : 'unknown'
      })
    }
    return outcome
  } finally {
    release()
  }
}
export async function executeClaudeResetGrant(args: {
  grantId: string
  requestId: string
  signal: AbortSignal
  isStale: () => boolean
  isStopped: () => boolean
  isChargedAccountActive: () => boolean
  resolveAuthPreparation: () => Promise<ClaudeRuntimeAuthPreparation | undefined> | undefined
  getCurrentReading: () => ProviderRateLimits | null
  getProxyOptions: () => {
    networkProxySettings?: NetworkProxySettings
    claudeAgentEnv?: Readonly<Record<string, string>>
  }
  refreshClaude: () => Promise<void>
  invalidateChargedAccountCache: () => void
  getState: () => Promise<RateLimitState>
}): Promise<ClaudeRateLimitResetResult> {
  if (
    !CLAUDE_RESET_GRANT_ID_REGEX.test(args.grantId) ||
    !CLAUDE_RESET_REQUEST_ID_REGEX.test(args.requestId)
  ) {
    throw new Error('Invalid Claude reset request.')
  }
  const auth = args.isStale() ? undefined : await args.resolveAuthPreparation()
  if (args.isStale()) {
    return { outcome: 'staleOffer' }
  }
  if (!auth || auth.runtime === 'wsl' || auth.usageError) {
    return { outcome: 'authError' }
  }
  const staleOffer = (): boolean => {
    const r = args.isStale() ? null : args.getCurrentReading()
    const slot = r?.usageMetadata?.readingAccount ?? r?.usageMetadata?.attemptedAccount
    return !(
      r &&
      r.status !== 'unavailable' &&
      (!slot || !auth.readingAccount || isSameUsageSlot(slot, auth.readingAccount)) &&
      getClaudeResetOffers(r).some((o) => o.grantId === args.grantId)
    )
  }
  if (staleOffer()) {
    return { outcome: 'staleOffer' }
  }
  if (H.checkClaudeRateLimitHold(H.resolveClaudeUsageHomeKey(auth))) {
    return args.isStopped() || !args.isChargedAccountActive()
      ? { outcome: 'rateLimited' }
      : { outcome: 'rateLimited', state: await args.getState() }
  }
  const credOpts = resolveClaudeOAuthCredentialReadOptions(auth)
  const readCred = (s: AbortSignal) => readClaudeOAuthCredentials(credOpts, s)
  const [credentials, organizationUuid] = await Promise.all([
    A.readClaudeCredentialsShared(JSON.stringify(credOpts ?? null), readCred, args.signal),
    resolveClaudeOrganizationUuid(auth)
  ])
  if (staleOffer()) {
    return { outcome: 'staleOffer' }
  }
  if (!credentials?.token || !organizationUuid) {
    return { outcome: 'authError' }
  }
  const outcome = await claimClaudeResetGrant({
    token: credentials.token,
    organizationUuid,
    grantId: args.grantId,
    requestId: args.requestId,
    signal: args.signal,
    shouldAbortBeforeSend: staleOffer,
    account: (() => {
      const proxy = args.getProxyOptions()
      return {
        configDir: auth.configDir,
        networkProxySettings: proxy.networkProxySettings,
        agentEnv: proxy.claudeAgentEnv
      }
    })()
  })
  if (outcome === 'staleOffer' || args.isStopped()) {
    return { outcome }
  }
  if (!args.isChargedAccountActive()) {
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
