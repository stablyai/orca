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

type LoginGeneration = {
  digest: string
  homes: Map<string, string | undefined>
  pending: number
  rejected?: { revoked: boolean }
}

// Only pending or rejected logins need tracking. Aliases share one rejection.
const digestByHome = new Map<string, string>()
const logins = new Map<string, LoginGeneration>()

function observeLogin(
  home: string,
  credentials: ClaudeOAuthCredentialReadResult
): LoginGeneration | null {
  if (credentials.unavailable && !credentials.token) {
    return null
  }
  const digest =
    credentials.token &&
    createHash('sha256')
      .update(credentials.token)
      .update(`:${credentials.accessTokenExpiresAt ?? Infinity}`)
      .digest('hex')
  const previous = digestByHome.get(home)
  if (previous && previous !== digest) {
    const login = logins.get(previous)
    login?.homes.delete(home)
    digestByHome.delete(home)
    if (!login?.homes.size) {
      logins.delete(previous)
    }
  }
  if (!digest) {
    return null
  }
  let login = logins.get(digest)
  if (!login || (previous === digest && login.homes.get(home) !== credentials.fileVersion)) {
    // A late 401 from the replaced file must not block its replacement.
    login = { digest, homes: login?.homes ?? new Map(), pending: 0 }
    logins.set(digest, login)
  }
  login.homes.set(home, credentials.fileVersion)
  digestByHome.set(home, digest)
  login.pending++
  return login
}

function finishRead(login: LoginGeneration): void {
  login.pending--
  if (!login.pending && !login.rejected && logins.get(login.digest) === login) {
    logins.delete(login.digest)
    for (const home of login.homes.keys()) {
      digestByHome.delete(home)
    }
  }
}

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
  const credentials = await readClaudeOAuthCredentials({
    ...resolveClaudeOAuthCredentialReadOptions(options?.authPreparation),
    includeFileVersion: true
  })
  const home = options?.authPreparation?.configDir ?? ''
  const generation = observeLogin(home, credentials)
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
  if (!credentials.token || !generation) {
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
  try {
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
    const expiresAt = credentials.accessTokenExpiresAt ?? Infinity
    const isBlocked = (): boolean =>
      expiresAt <= Date.now() ||
      generation.rejected !== undefined ||
      !generation.homes.has(home) ||
      logins.get(generation.digest) !== generation
    const authPreparation = options?.authPreparation
    // A WSL guest's proxy address may not resolve from the Windows host.
    const proxyAccount =
      authPreparation && authPreparation.runtime !== 'wsl'
        ? {
            configDir: authPreparation.configDir,
            networkProxySettings: options?.networkProxySettings
          }
        : undefined
    const usage = isBlocked()
      ? null
      : await fetchClaudeOAuthUsage(credentials.token, options?.signal, proxyAccount, isBlocked)
    if (!usage) {
      return staleTokenResult(credentials, metadata, generation.rejected?.revoked ?? false, [])
    }
    if (usage.status !== 'ok') {
      return usage
    }
    if (options?.signal?.aborted) {
      return abortedClaudeRateLimitResult()
    }
    return {
      ...usage,
      ...(credentials.planType ? { planType: credentials.planType } : {}),
      usageMetadata: { ...usage.usageMetadata, ...metadata }
    }
  } catch (error) {
    const { failureKind } = classifyClaudeOAuthUsageError(error)
    if (failureKind === 'stale-token') {
      const revoked = error instanceof OAuthUsageError && /revoked/i.test(error.message)
      if (error instanceof OAuthUsageError && error.status === 401) {
        generation.rejected = { revoked }
      }
      return staleTokenResult(credentials, metadata, revoked, ['oauth'])
    }
    // Retain both the 429 polling delay and its user-visible cause.
    const retryAfterMs = error instanceof OAuthUsageError ? error.retryAfterMs : null
    return makeClaudeUsageResult(
      'error',
      (failureKind === 'rate-limited' || failureKind === 'missing-scope') &&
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
  } finally {
    finishRead(generation)
  }
}

function staleTokenResult(
  credentials: ClaudeOAuthCredentialReadResult,
  metadata: UsageRateLimitMetadata,
  revoked: boolean,
  attemptedSources: UsageRateLimitMetadata['attemptedSources']
): ProviderRateLimits {
  const renewable =
    credentials.hasRefreshableCredentials &&
    (credentials.refreshTokenExpiresAt ?? Infinity) > Date.now() &&
    !revoked
  return makeClaudeUsageResult(
    'error',
    renewable
      ? 'Claude usage updates the next time Claude runs.'
      : 'Sign in again to use this account.',
    {
      ...metadata,
      failureKind: renewable ? 'stale-token' : 'missing-credentials',
      attemptedSources
    }
  )
}
