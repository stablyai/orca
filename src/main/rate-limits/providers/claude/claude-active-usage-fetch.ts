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
  const prov = auth?.provenance ?? 'system'
  const home = H.resolveClaudeUsageHomeKey(auth)
  const hold = H.checkClaudeRateLimitHold(home)
  if (hold) {
    options?.onAdmissionOutcome?.('cached-429-hold')
    return makeClaudeUsageResult('error', hold.message, {
      authProvenance: prov,
      failureKind: 'rate-limited',
      attemptedSources: ['oauth'],
      retryAtMs: hold.retryAtMs
    })
  }
  const credOpts = resolveClaudeOAuthCredentialReadOptions(auth)
  const readCred = (s: AbortSignal) => readClaudeOAuthCredentials(credOpts, s)
  const credentials = await A.readClaudeCredentialsShared(
    JSON.stringify(credOpts ?? null),
    readCred,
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
  const tok = credentials.token
  const dig = H.hashClaudeUsageToken(tok)
  const rej = options?.rejectedTokensByHome
  const prevRej = rej?.get(home)
  if (prevRej?.fingerprint === dig) {
    options?.onAdmissionOutcome?.('cached-auth-or-400-hold')
    return usageErrorResult(prevRej.error, credentials, metadata)
  }
  const [exp, sig] = [options?.explicit === true, options?.signal]
  const proxy =
    auth && auth.runtime !== 'wsl'
      ? { configDir: auth.configDir, networkProxySettings: options?.networkProxySettings }
      : undefined
  const req = { k: home, d: dig, exp, at: options?.requestedAt, sig }
  const bRes = await A.admitClaudeRead({
    ...req,
    ep: 'base',
    grant: options?.includeResetGrants !== false && auth?.runtime !== 'wsl',
    run: async (s, h) => {
      const value = await fetchClaudeOAuthUsage(tok, s, proxy, h)
      const ok = value.status === 'ok'
      return s.aborted && !ok ? { kind: 'aborted' } : { kind: 'ok', value, cacheable: ok }
    }
  })
  if (bRes.kind !== 'ok') {
    if (bRes.kind === 'aborted') {
      return abortedClaudeRateLimitResult()
    }
    const err = bRes.error
    if (rej && err instanceof OAuthUsageError && (err.status === 401 || err.status === 403)) {
      const error = H.sanitizeClaudeOAuthError(err)
      rej.set(home, { fingerprint: dig, error, rejectedAt: Date.now() })
    }
    options?.onAdmissionOutcome?.(bRes.outcome)
    return usageErrorResult(err, credentials, metadata, bRes.retryAtMs)
  }
  const usage = bRes.value
  if (usage.status !== 'ok') {
    A.finishClaudeBaseCycleGrant(bRes.cycle, false)
    options?.onAdmissionOutcome?.(bRes.outcome)
    return usage
  }
  rej?.delete(home)
  const elig = isClaudeResetGrantEligible(usage, {
    includeResetGrants: options?.includeResetGrants,
    runtime: auth?.runtime,
    explicit: exp,
    authProvenance: prov,
    readingAccount: auth?.readingAccount,
    previousReading: options?.previousReading
  })
  const runGrant = async (s: AbortSignal, h: A.ClaudeDispatchHooks) => {
    let [cacheable, skipped] = [false, false]
    const onCacheable = () => void (cacheable = true)
    const onSkipped = () => void (skipped = true)
    const gh = { ...h, onCacheable, onSkipped }
    return {
      kind: 'ok' as const,
      value: await fetchClaudeResetGrants(tok, s, proxy, undefined, gh),
      cacheable,
      skipped
    }
  }
  const gRes = elig ? await A.admitClaudeRead({ ...req, ep: 'grant', run: runGrant }) : null
  const g = gRes && gRes.kind !== 'aborted' ? gRes : null
  const gDeny = g?.outcome === 'fresh-http-denial'
  const gOk = !sig?.aborted && (!elig || (g?.kind === 'ok' && g.ok && !gDeny))
  A.finishClaudeBaseCycleGrant(bRes.cycle, gOk)
  if (sig?.aborted) {
    return abortedClaudeRateLimitResult()
  }
  const [grants, retryAtMs] = [g?.kind === 'ok' ? g.value : null, g?.retryAtMs]
  options?.onAdmissionOutcome?.(gDeny ? 'fresh-http-denial' : bRes.outcome)
  const credits = grants
    ? { claudeResetGrants: grants, rateLimitResetCredits: summarizeClaudeResetCredits(grants) }
    : {}
  return {
    ...usage,
    ...(credentials.planType ? { planType: credentials.planType } : {}),
    ...credits,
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
      : failureKind === 'rate-limited'
        ? H.CLAUDE_USAGE_MSG.r
        : failureKind === 'missing-scope'
          ? H.CLAUDE_USAGE_MSG.s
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
