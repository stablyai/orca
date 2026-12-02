import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { readCodexJwtExpiryMs } from '../../../codex-accounts/credentials/codex-auth-identity'
import {
  CODEX_BACKEND_TIMEOUT_MS,
  codexBackendAuthHeaders,
  readCodexBackendTokens,
  type CodexBackendRequest,
  type CodexBackendTokens
} from './codex-backend-auth'
import { requestCodexBackendUsage } from './codex-backend-usage-client'
import type { CodexRateLimitFetchOptions } from './codex-rate-limit-fetch-options'
import { getMainHttpClient } from '../../../network/http-client'
import { probeCodexAuthPresence } from './codex-auth-presence'
import { abortedCodexRateLimitResult, codexUnavailable } from './codex-rate-limit-fetch-result'
import { supplementCodexRateLimitResetCredits } from './codex-reset-credit-client'
import { withUsageReadingAccount } from '../usage-reading-account'

export function requestCodexBackend(url: string, init: RequestInit): Promise<Response> {
  return getMainHttpClient().fetch(url, { ...init, credentials: 'omit' })
}

export async function fetchCodexBackendOnlyUsage(
  options: CodexRateLimitFetchOptions
): Promise<ProviderRateLimits> {
  const read = async (): Promise<ProviderRateLimits> => {
    if (options.signal?.aborted) {
      return abortedCodexRateLimitResult()
    }
    const presence = await probeCodexAuthPresence(options.codexHomePath, { signal: options.signal })
    if (options.signal?.aborted) {
      return abortedCodexRateLimitResult()
    }
    if (presence === 'absent') {
      return codexUnavailable('Codex not signed in', 'unavailable')
    }
    if (presence !== 'present') {
      return codexUnavailable(
        presence === 'timeout'
          ? 'Timed out while checking Codex sign-in status'
          : 'Codex sign-in status is unavailable',
        'error'
      )
    }
    try {
      const result = await readCodexBackendOnlyUsage(requestCodexBackend, options)
      if (options.signal?.aborted) {
        return abortedCodexRateLimitResult()
      }
      if (result) {
        return result.status === 'ok'
          ? await supplementCodexRateLimitResetCredits(result, requestCodexBackend, options)
          : result
      }
    } catch {
      if (options.signal?.aborted) {
        return abortedCodexRateLimitResult()
      }
    }
    return codexUnavailable('Codex usage is unavailable', 'error')
  }
  return withUsageReadingAccount(await read(), options.readingAccount)
}

/** Codex renews a lapsed access token on its next run, so the login is not signed out. */
function waitingForCodex(): ProviderRateLimits {
  return {
    provider: 'codex',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: 'Codex access token expired; usage updates the next time Codex runs',
    status: 'error',
    usageMetadata: { source: 'web', failureKind: 'delegated-refresh-required' }
  }
}

/** API-key, Bedrock and unparseable logins have no ChatGPT usage to read. */
function usageUnavailable(): ProviderRateLimits {
  return {
    provider: 'codex',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: 'Codex usage is unavailable for this login',
    status: 'unavailable',
    usageMetadata: { source: 'web', failureKind: 'usage-unavailable' }
  }
}

async function readTokensUnlessUnparseable(
  options: CodexRateLimitFetchOptions | undefined,
  signal: AbortSignal
): Promise<CodexBackendTokens | null> {
  try {
    return await readCodexBackendTokens(options, signal)
  } catch (error) {
    if (error instanceof SyntaxError) {
      return null
    }
    throw error
  }
}

/** One HTTP read that never spawns Codex, so a login Orca has not selected never has its tokens rotated. */
export async function readCodexBackendOnlyUsage(
  request: CodexBackendRequest,
  options: CodexRateLimitFetchOptions | undefined
): Promise<ProviderRateLimits | null> {
  const signal = abortSignalWithTimeout(options?.signal, CODEX_BACKEND_TIMEOUT_MS)
  const tokens = await readTokensUnlessUnparseable(options, signal)
  if (signal.aborted) {
    return null
  }
  if (!tokens) {
    return usageUnavailable()
  }
  const expiresAtMs = readCodexJwtExpiryMs(tokens.accessToken)
  if (expiresAtMs !== null && expiresAtMs <= Date.now()) {
    return waitingForCodex()
  }
  const result = await requestCodexBackendUsage(request, codexBackendAuthHeaders(tokens), signal, {
    preserveRetryAfter: true
  })
  return result?.usageMetadata?.failureKind === 'stale-token' ? waitingForCodex() : result
}
