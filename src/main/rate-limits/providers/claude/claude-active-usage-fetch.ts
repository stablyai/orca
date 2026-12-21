import type {
  ProviderRateLimits,
  UsageRateLimitMetadata
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  readClaudeOAuthCredentials,
  type ClaudeOAuthCredentialReadResult,
  resolveClaudeOAuthCredentialReadOptions
} from './claude-oauth-credentials'
import { fetchClaudeOAuthUsage } from './claude-oauth-usage-request'
import { fetchClaudeResetGrants, isClaudeResetGrantEligible } from './claude-reset-grants'
import { summarizeClaudeResetCredits } from '../../../../shared/agent-usage/rate-limits/claude-reset-grants'
import { classifyClaudeOAuthUsageError } from './claude-usage-error-classification'
import { OAuthUsageError } from './claude-oauth-usage-error'
import type { ClaudeRateLimitFetchOptions } from './claude-usage-fetch-options'
import {
  abortedClaudeRateLimitResult,
  CLAUDE_NON_SUBSCRIPTION_USAGE_MESSAGE,
  makeClaudeUsageResult
} from './claude-usage-result'
import { CLAUDE_PROFILE_MISSING_MESSAGE } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { CLAUDE_ACCOUNT_NEEDS_SIGN_IN_MESSAGE } from '../../../../shared/agent-accounts/claude/claude-sign-in-link'
import { withUsageReadingAccount } from '../usage-reading-account'
import { resolveLoginShellEnvironment } from '../../../startup/shell-environment/login-shell-environment'
import { findCopiedSystemDefaultMismatch } from './claude-copied-system-default'
import { claudeUsesNonSubscriptionAuth } from './claude-non-subscription-auth'
import * as A from './claude-usage-admission'
import * as H from './claude-usage-holds'

/** Usage observes the account; only a user-started Claude process may refresh its login. */
export async function fetchActiveClaudeRateLimits(
  options?: ClaudeRateLimitFetchOptions
): Promise<ProviderRateLimits> {
  // Name the login a reading came from so its plan and errors never follow another account's.
  return withUsageReadingAccount(
    await readActiveClaudeRateLimits(options),
    options?.authPreparation?.readingAccount
  )
}

async function readActiveClaudeRateLimits(
  options?: ClaudeRateLimitFetchOptions
): Promise<ProviderRateLimits> {
  const usageError = options?.authPreparation?.usageError
  if (usageError) {
    return makeClaudeUsageResult('error', usageError, {
      failureKind:
        usageError === CLAUDE_PROFILE_MISSING_MESSAGE ||
        usageError === CLAUDE_ACCOUNT_NEEDS_SIGN_IN_MESSAGE
          ? 'missing-credentials'
          : 'usage-unavailable',
      attemptedSources: []
    })
  }
  if (options?.signal?.aborted) {
    return abortedClaudeRateLimitResult()
  }
  const auth = options?.authPreparation
  const authProvenance = auth?.provenance ?? 'system'
  const homeKey = H.resolveClaudeUsageHomeKey(auth)
  const hold = H.checkClaudeRateLimitHold(homeKey)
  if (hold) {
    options?.onAdmissionOutcome?.('cached-429-hold')
    return makeClaudeUsageResult('error', hold.message, {
      authProvenance,
      failureKind: 'rate-limited',
      attemptedSources: ['oauth'],
      retryAtMs: hold.retryAtMs
    })
  }
  const credOpts = resolveClaudeOAuthCredentialReadOptions(auth)
  const credentials = await A.readClaudeCredentialsShared(
    JSON.stringify(credOpts ?? null),
    (s) => readClaudeOAuthCredentials(credOpts, s),
    options?.signal
  )
  if (!credentials || options?.signal?.aborted) {
    return abortedClaudeRateLimitResult()
  }
  const metadata = {
    credentialSource: credentials.source,
    authProvenance: options?.authPreparation?.provenance ?? 'system'
  }
  // System Default without login may be an API-key/non-Claude user, not a signed-out account.
  if (
    !credentials.token &&
    !credentials.unavailable &&
    !credentials.hasRefreshableCredentials &&
    !credentials.hasSubscriptionRecord &&
    metadata.authProvenance === 'system'
  ) {
    if (options?.authPreparation?.runtime !== 'wsl') {
      const loginEnv = await resolveLoginShellEnvironment({ cachedOnly: true }).catch(() => null)
      if (
        loginEnv?.CLAUDE_CODE_OAUTH_TOKEN?.trim() ||
        process.env.CLAUDE_CODE_OAUTH_TOKEN?.trim()
      ) {
        return makeClaudeUsageResult('error', 'Claude usage updates the next time Claude runs.', {
          ...metadata,
          failureKind: 'missing-scope',
          attemptedSources: []
        })
      }
      if (await claudeUsesNonSubscriptionAuth(options?.authPreparation?.configDir)) {
        return makeClaudeUsageResult('error', CLAUDE_NON_SUBSCRIPTION_USAGE_MESSAGE, {
          ...metadata,
          failureKind: 'usage-unavailable',
          attemptedSources: [],
          apiKeyBilling: true
        })
      }
    }
    return makeClaudeUsageResult('unavailable', CLAUDE_NON_SUBSCRIPTION_USAGE_MESSAGE, {
      ...metadata,
      failureKind: 'missing-credentials',
      attemptedSources: []
    })
  }
  if (!credentials.token) {
    return makeClaudeUsageResult(
      'error',
      credentials.unavailable
        ? 'Claude usage is unavailable.'
        : 'Sign in again to use this account.',
      {
        ...metadata,
        failureKind: credentials.unavailable ? 'keychain-unavailable' : 'missing-credentials',
        attemptedSources: []
      }
    )
  }
  if (metadata.authProvenance === 'system' && options?.authPreparation?.runtime !== 'wsl') {
    const copiedMismatch = await findCopiedSystemDefaultMismatch(credentials, options?.signal)
    if (options?.signal?.aborted) {
      return abortedClaudeRateLimitResult()
    }
    if (copiedMismatch) {
      return makeClaudeUsageResult(
        'error',
        `System default credentials match ${copiedMismatch.email}. Sign in to System default again.`,
        {
          ...metadata,
          failureKind: 'missing-credentials',
          attemptedSources: []
        }
      )
    }
  }
  const token = credentials.token
  const explicit = options?.explicit === true
  const proxyAccount =
    auth && auth.runtime !== 'wsl'
      ? { configDir: auth.configDir, networkProxySettings: options?.networkProxySettings }
      : undefined
  const baseArgs = {
    homeKey,
    tokenDigest: H.hashClaudeUsageToken(token),
    explicit,
    requestedAt: options?.requestedAt,
    signal: options?.signal
  }
  const baseResult = await A.admitClaudeRead({
    ...baseArgs,
    endpoint: 'base',
    needsGrantCheck: options?.includeResetGrants !== false && auth?.runtime !== 'wsl',
    dispatch: async (s, hooks) => {
      const usage = await fetchClaudeOAuthUsage(token, s, proxyAccount, hooks)
      return s.aborted && usage.status !== 'ok'
        ? { kind: 'aborted' }
        : { kind: 'ok', value: usage, cacheable: usage.status === 'ok' }
    }
  })
  if (baseResult.kind !== 'ok') {
    if (baseResult.kind === 'aborted') {
      return abortedClaudeRateLimitResult()
    }
    options?.onAdmissionOutcome?.(baseResult.outcome)
    return usageErrorResult(baseResult.error, credentials, metadata, baseResult.retryAtMs)
  }
  const usage = baseResult.value
  if (usage.status !== 'ok') {
    A.finishClaudeBaseCycleGrant(baseResult.cycle, false)
    options?.onAdmissionOutcome?.(baseResult.outcome)
    return usage
  }
  const eligible = isClaudeResetGrantEligible(usage, {
    includeResetGrants: options?.includeResetGrants,
    runtime: auth?.runtime,
    explicit,
    authProvenance,
    readingAccount: auth?.readingAccount,
    previousReading: options?.previousReading
  })
  const grantResult = eligible
    ? await A.admitClaudeRead({
        ...baseArgs,
        endpoint: 'grant',
        dispatch: async (s, hooks) => {
          let cacheable = false
          let skipped = false
          const value = await fetchClaudeResetGrants(token, s, proxyAccount, undefined, {
            ...hooks,
            onCacheable: () => void (cacheable = true),
            onSkipped: () => void (skipped = true)
          })
          return { kind: 'ok', value, cacheable, skipped }
        }
      })
    : null
  const grantDenied =
    grantResult && grantResult.kind !== 'aborted' && grantResult.outcome === 'fresh-http-denial'
  const grantOk =
    !options?.signal?.aborted &&
    (!eligible || (grantResult?.kind === 'ok' && grantResult.ok && !grantDenied))
  A.finishClaudeBaseCycleGrant(baseResult.cycle, grantOk)
  if (options?.signal?.aborted) {
    return abortedClaudeRateLimitResult()
  }
  const claudeResetGrants = grantResult?.kind === 'ok' ? grantResult.value : null
  const retryAtMs =
    grantResult && grantResult.kind !== 'aborted' ? grantResult.retryAtMs : undefined
  options?.onAdmissionOutcome?.(grantDenied ? 'fresh-http-denial' : baseResult.outcome)
  return {
    ...usage,
    ...(credentials.planType ? { planType: credentials.planType } : {}),
    ...(claudeResetGrants
      ? {
          claudeResetGrants,
          rateLimitResetCredits: summarizeClaudeResetCredits(claudeResetGrants)
        }
      : {}),
    usageMetadata: { ...usage.usageMetadata, ...metadata, ...(retryAtMs ? { retryAtMs } : {}) }
  }
}

function usageErrorResult(
  error: unknown,
  credentials: ClaudeOAuthCredentialReadResult,
  metadata: UsageRateLimitMetadata,
  explicitRetryAtMs?: number
): ProviderRateLimits {
  const { failureKind } = classifyClaudeOAuthUsageError(error)
  if (failureKind === 'stale-token' && !canClaudeRenewLogin(credentials, error)) {
    return makeClaudeUsageResult('error', 'Sign in again to use this account.', {
      ...metadata,
      failureKind: 'missing-credentials',
      attemptedSources: ['oauth']
    })
  }
  // Retain both the 429 polling delay and its user-visible cause.
  const retryAtMs =
    explicitRetryAtMs ??
    (error instanceof OAuthUsageError && error.retryAfterMs
      ? Date.now() + error.retryAfterMs
      : undefined)
  return makeClaudeUsageResult(
    'error',
    failureKind === 'stale-token'
      ? // Idle login's access token lapsed, not the login; Claude refreshes it when it next runs.
        'Claude usage updates the next time Claude runs.'
      : (failureKind === 'rate-limited' || failureKind === 'missing-scope') &&
          error instanceof OAuthUsageError
        ? error.message
        : 'Claude usage is unavailable.',
    {
      ...metadata,
      failureKind,
      attemptedSources: ['oauth'],
      ...(retryAtMs !== undefined ? { retryAtMs } : {})
    }
  )
}

// Mirrors Claude Code's own refreshability check; anything else needs a new sign-in.
function canClaudeRenewLogin(
  credentials: ClaudeOAuthCredentialReadResult,
  error: unknown
): boolean {
  const refreshTokenExpiresAt = credentials.refreshTokenExpiresAt
  return (
    credentials.hasRefreshableCredentials &&
    (refreshTokenExpiresAt === undefined || refreshTokenExpiresAt > Date.now()) &&
    !(error instanceof OAuthUsageError && /revoked/i.test(error.message))
  )
}
