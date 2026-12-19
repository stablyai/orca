import { createHash } from 'node:crypto'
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
import { refreshIdleClaudeLogin, type ClaudeOAuthRefreshOutcome } from './claude-oauth-refresh'
import { fetchClaudeResetGrants } from './claude-reset-grants'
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

/** Usage observes the account; it renews only an idle saved account's lapsed login. */
export async function fetchActiveClaudeRateLimits(
  options?: ClaudeRateLimitFetchOptions
): Promise<ProviderRateLimits> {
  // Name the login a reading came from so its plan and errors never follow another account's.
  return withUsageReadingAccount(
    await readActiveClaudeRateLimits(options),
    options?.authPreparation?.readingAccount
  )
}

/** A saved account's lapsed login renews here only while no Claude runs in its folder; otherwise
 *  Claude renews it when it next runs there. Undefined when no renewal was tried. */
async function renewIdleManagedLogin(
  credentials: ClaudeOAuthCredentialReadResult,
  options: ClaudeRateLimitFetchOptions | undefined
): Promise<ClaudeOAuthRefreshOutcome | undefined> {
  const preparation = options?.authPreparation
  if (
    !preparation?.envPatch.CLAUDE_CONFIG_DIR ||
    preparation.runtime === 'wsl' ||
    credentials.source !== 'credentials-file' ||
    !credentials.hasRefreshableCredentials ||
    (credentials.accessTokenExpiresAt ?? Infinity) > Date.now() ||
    options?.signal?.aborted
  ) {
    return undefined
  }
  return refreshIdleClaudeLogin(preparation.configDir, options?.signal, {
    configDir: preparation.configDir,
    networkProxySettings: options?.networkProxySettings
  })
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
  const readOptions = resolveClaudeOAuthCredentialReadOptions(options?.authPreparation)
  let credentials = await readClaudeOAuthCredentials(readOptions)
  const renewal = await renewIdleManagedLogin(credentials, options)
  if (renewal === 'refreshed') {
    credentials = await readClaudeOAuthCredentials(readOptions)
  }
  const metadata = {
    credentialSource: credentials.source,
    authProvenance: options?.authPreparation?.provenance ?? 'system'
  }
  // The server refused the refresh token: the login itself expired, so only signing in helps.
  if (renewal === 'rejected') {
    return makeClaudeUsageResult('error', 'Sign in again to use this account.', {
      ...metadata,
      failureKind: 'missing-credentials',
      attemptedSources: ['oauth']
    })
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
  // An idle login's lapsed token stays rejected; re-sending it each pass draws an hour-long 429.
  const hold =
    options?.rejectedTokensByHome && options.authPreparation
      ? {
          byHome: options.rejectedTokensByHome,
          home: options.authPreparation.configDir,
          fingerprint: createHash('sha256').update(credentials.token).digest('hex')
        }
      : null
  const rejection = hold?.byHome.get(hold.home)
  if (
    !options?.ignoreRejectedTokenHold &&
    hold &&
    rejection?.fingerprint === hold.fingerprint &&
    Date.now() - rejection.rejectedAt < REJECTED_TOKEN_RETRY_MS
  ) {
    return usageErrorResult(rejection.error, credentials, metadata)
  }
  try {
    const authPreparation = options?.authPreparation
    // A WSL guest's proxy address may not resolve from the Windows host.
    const proxyAccount =
      authPreparation && authPreparation.runtime !== 'wsl'
        ? {
            configDir: authPreparation.configDir,
            networkProxySettings: options?.networkProxySettings
          }
        : undefined
    const usage = await fetchClaudeOAuthUsage(credentials.token, options?.signal, proxyAccount)
    if (usage.status !== 'ok') {
      return usage
    }
    const claudeResetGrants =
      options?.includeResetGrants !== false && authPreparation?.runtime !== 'wsl'
        ? await fetchClaudeResetGrants(credentials.token, options?.signal, proxyAccount)
        : null
    if (options?.signal?.aborted) {
      return abortedClaudeRateLimitResult()
    }
    return {
      ...usage,
      ...(credentials.planType ? { planType: credentials.planType } : {}),
      ...(claudeResetGrants
        ? {
            claudeResetGrants,
            rateLimitResetCredits: summarizeClaudeResetCredits(claudeResetGrants)
          }
        : {}),
      usageMetadata: { ...usage.usageMetadata, ...metadata }
    }
  } catch (error) {
    // Only a token past its stored expiry stays rejected; a valid token's 401 blip retries next pass.
    if (
      hold &&
      (credentials.accessTokenExpiresAt ?? Infinity) <= Date.now() &&
      classifyClaudeOAuthUsageError(error).failureKind === 'stale-token'
    ) {
      hold.byHome.set(hold.home, { fingerprint: hold.fingerprint, error, rejectedAt: Date.now() })
    }
    return usageErrorResult(error, credentials, metadata)
  }
}

function usageErrorResult(
  error: unknown,
  credentials: ClaudeOAuthCredentialReadResult,
  metadata: UsageRateLimitMetadata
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
  const retryAfterMs = error instanceof OAuthUsageError ? error.retryAfterMs : null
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
      ...(retryAfterMs ? { retryAtMs: Date.now() + retryAfterMs } : {})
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

// Rare enough that a stale stored expiry still recovers without drawing a 429.
const REJECTED_TOKEN_RETRY_MS = 60 * 60 * 1000
