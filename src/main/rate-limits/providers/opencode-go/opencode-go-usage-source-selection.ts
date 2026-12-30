import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import type {
  ProviderRateLimits,
  UsageRateLimitMetadata
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  resolveOpenCodeGoApiKey,
  type OpenCodeGoApiKeyResolution
} from './opencode-go-api-key-source'
import { makeOpenCodeGoZenBalance, type OpenCodeGoUsageWindows } from './opencode-go-status-parsing'
import type { OpenCodeCredentialBackend } from '../../../opencode/accounts/opencode-credential-backend'
import {
  fetchOpenCodeGoUsageWithApiKey,
  type OpenCodeGoUsageApiOutcome
} from './opencode-go-usage-api'
import { fetchOpenCodeGoRateLimits, normalizeCookieInput } from './opencode-go-usage-fetcher'

export type OpenCodeGoUsageSourceInput = {
  /** Explicit Orca override; the highest-precedence key tier. */
  settingsApiKey?: string
  environment?: NodeJS.ProcessEnv
  backend?: OpenCodeCredentialBackend
  cwd?: string
  cookie: string
  workspaceIdOverride?: string
  networkProxySettings?: NetworkProxySettings
  signal?: AbortSignal
  /** User refreshes skip both Console org backoffs (no Go verdict and unproven failures). */
  force?: boolean
  /** Lets the caller record key presence without handling the key itself. */
  onApiKeyResolved?: (resolution: OpenCodeGoApiKeyResolution) => void
}

function emptyResult(
  error: string,
  status: 'error' | 'unavailable',
  usageMetadata?: UsageRateLimitMetadata
): ProviderRateLimits {
  return {
    provider: 'opencode-go',
    session: null,
    weekly: null,
    monthly: null,
    updatedAt: Date.now(),
    error,
    status,
    ...(usageMetadata ? { usageMetadata } : {})
  }
}

function usageResult(
  windows: OpenCodeGoUsageWindows,
  credentialSource: string
): ProviderRateLimits {
  return {
    provider: 'opencode-go',
    session: windows.session,
    weekly: windows.weekly,
    monthly: windows.monthly,
    extraUsage: makeOpenCodeGoZenBalance(null, 'api-key-source'),
    updatedAt: Date.now(),
    error: null,
    status: 'ok',
    usageMetadata: { source: 'web', credentialSource }
  }
}

// OpenCode checks Go only when its usage panel opens; polls must not keep asking Zen-only orgs.
const CONSOLE_NO_GO_RECHECK_MS = 6 * 60 * 60 * 1000
// Any other failure from an unproven org (timeout, 5xx, 401, HTML) is not a verdict, so recheck sooner.
const CONSOLE_UNPROVEN_FAILURE_RECHECK_MS = 60 * 60 * 1000
// Console orgs that returned Go usage in this process; only these surface Go errors.
const consoleOrgsWithGo = new Set<string>()
// Console org -> earliest time an automated poll may ask it again.
const consoleOrgsRecheckAt = new Map<string, number>()

/** Zen-only accounts have a Console sign-in too, so it stays hidden until it shows Go usage. */
function recordConsoleGoVerdict(orgId: string, outcome: OpenCodeGoUsageApiOutcome): void {
  if (outcome.kind === 'ok') {
    consoleOrgsWithGo.add(orgId)
    consoleOrgsRecheckAt.delete(orgId)
  } else if (outcome.kind === 'no-subscription') {
    consoleOrgsWithGo.delete(orgId)
    consoleOrgsRecheckAt.set(orgId, Date.now() + CONSOLE_NO_GO_RECHECK_MS)
  } else if (!consoleOrgsWithGo.has(orgId)) {
    consoleOrgsRecheckAt.set(orgId, Date.now() + CONSOLE_UNPROVEN_FAILURE_RECHECK_MS)
  }
}

function consoleOrgBackingOff(orgId: string): boolean {
  const recheckAt = consoleOrgsRecheckAt.get(orgId)
  return recheckAt !== undefined && Date.now() < recheckAt
}

// Keep auth and entitlement verdicts actionable; generic parse errors misled #22257.
function apiFailureResult(
  outcome: Exclude<OpenCodeGoUsageApiOutcome, { kind: 'ok' }>,
  credentialSource: string
): ProviderRateLimits {
  if (outcome.kind === 'no-subscription') {
    return emptyResult(
      'This OpenCode account has no OpenCode Go subscription. Subscribe at opencode.ai to see Go usage.',
      'error',
      { source: 'web', credentialSource, failureKind: 'no-subscription' }
    )
  }
  if (outcome.kind === 'unauthorized') {
    return emptyResult(
      credentialSource === 'opencode-console-login'
        ? 'OpenCode Console rejected the saved sign-in. Open OpenCode and run /connect, or add an OpenCode Go key in Settings.'
        : 'The OpenCode Go API key was rejected. Run /connect in OpenCode, or replace the key in Settings.',
      'error',
      { source: 'web', credentialSource, failureKind: 'stale-token' }
    )
  }
  return emptyResult(outcome.message, 'error', {
    source: 'web',
    credentialSource,
    failureKind: outcome.failureKind ?? 'server'
  })
}

function fetchWithoutApiKey(
  input: OpenCodeGoUsageSourceInput
): Promise<ProviderRateLimits> | ProviderRateLimits {
  if (input.signal?.aborted) {
    return emptyResult('OpenCode Go usage request cancelled', 'unavailable')
  }
  return normalizeCookieInput(input.cookie)
    ? fetchOpenCodeGoRateLimits(
        input.cookie,
        input.workspaceIdOverride,
        input.networkProxySettings,
        input.signal
      )
    : emptyResult('No OpenCode Go API key or session cookie configured', 'unavailable', {
        failureKind: 'missing-credentials',
        apiKeyBilling: true
      })
}

/** A Console sign-in alone does not prove Go; report and surface it only once usage answers. */
async function fetchConsoleLoginUsage(
  input: OpenCodeGoUsageSourceInput,
  resolution: Extract<OpenCodeGoApiKeyResolution, { tier: 'opencode-console-login' }>,
  onUnavailable = () => {
    input.onApiKeyResolved?.({ status: 'missing' })
    return fetchWithoutApiKey(input)
  }
): Promise<ProviderRateLimits> {
  const { key, tier, orgId } = resolution
  // A configured cookie keeps main's path: it also carries the Zen balance and workspace override.
  if (normalizeCookieInput(input.cookie) || (!input.force && consoleOrgBackingOff(orgId))) {
    return onUnavailable()
  }
  const outcome = await fetchOpenCodeGoUsageWithApiKey(key, input.signal, orgId)
  // A caller abort says nothing about the org, so it neither proves Go nor starts a backoff.
  if (input.signal?.aborted) {
    return emptyResult('OpenCode Go usage request cancelled', 'unavailable')
  }
  recordConsoleGoVerdict(orgId, outcome)
  if (!consoleOrgsWithGo.has(orgId)) {
    return onUnavailable()
  }
  input.onApiKeyResolved?.(resolution)
  return outcome.kind === 'ok'
    ? usageResult(outcome.windows, tier)
    : apiFailureResult(outcome, tier)
}

/** Prefer the keyed usage endpoint; retain cookie fallback for Black and other legacy-console accounts. */
export async function fetchOpenCodeGoUsage(
  input: OpenCodeGoUsageSourceInput
): Promise<ProviderRateLimits> {
  if (input.signal?.aborted) {
    return emptyResult('OpenCode Go usage request cancelled', 'unavailable')
  }
  const context = input.settingsApiKey?.trim()
    ? {}
    : {
        ...(input.environment ? { environment: input.environment } : {}),
        ...(input.backend ? { backend: input.backend } : {}),
        ...(input.cwd ? { cwd: input.cwd } : {})
      }
  const hasCookie = Boolean(normalizeCookieInput(input.cookie))
  const apiKeyResolution = await resolveOpenCodeGoApiKey({
    settingsOverride: input.settingsApiKey,
    signal: input.signal,
    // Pi has no workspace ID to match the cookie's Go usage and Zen balance.
    skipPi: hasCookie,
    ...context
  })
  if (input.signal?.aborted) {
    return emptyResult('OpenCode Go usage request cancelled', 'unavailable')
  }
  if (apiKeyResolution.status === 'found' && apiKeyResolution.tier === 'opencode-console-login') {
    return fetchConsoleLoginUsage(input, apiKeyResolution)
  }
  const consoleFallback =
    apiKeyResolution.status === 'found' && apiKeyResolution.tier === 'pi-auth-file'
      ? apiKeyResolution.consoleFallback
      : undefined
  if (!consoleFallback) {
    input.onApiKeyResolved?.(apiKeyResolution)
  }
  if (apiKeyResolution.status === 'credential-database-unreadable' && !hasCookie) {
    return emptyResult(
      "Could not read OpenCode's credential database, so OPENCODE_API_KEY was not used; it may be a Zen key. Add your OpenCode Go key in Settings, or retry.",
      'error',
      { failureKind: 'usage-unavailable' }
    )
  }
  if (apiKeyResolution.status !== 'found') {
    return fetchWithoutApiKey(input)
  }

  const { key, tier } = apiKeyResolution
  const outcome = await fetchOpenCodeGoUsageWithApiKey(key, input.signal)
  if (input.signal?.aborted) {
    return emptyResult('OpenCode Go usage request cancelled', 'unavailable')
  }
  if (outcome.kind === 'ok') {
    if (consoleFallback) {
      input.onApiKeyResolved?.(apiKeyResolution)
    }
    return usageResult(outcome.windows, tier)
  }
  if (consoleFallback) {
    return fetchConsoleLoginUsage(input, consoleFallback, () => {
      input.onApiKeyResolved?.(apiKeyResolution)
      return apiFailureResult(outcome, tier)
    })
  }
  if (!hasCookie) {
    return apiFailureResult(outcome, tier)
  }
  // Black-only keys lack Go entitlement; those accounts still need console-session usage.
  const cookieResult = await fetchOpenCodeGoRateLimits(
    input.cookie,
    input.workspaceIdOverride,
    input.networkProxySettings,
    input.signal
  )
  if (input.signal?.aborted) {
    return emptyResult('OpenCode Go usage request cancelled', 'unavailable')
  }
  return cookieResult.status === 'ok' ? cookieResult : apiFailureResult(outcome, tier)
}
