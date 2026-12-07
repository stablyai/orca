import type {
  CodexRateLimitResetOutcome,
  ProviderRateLimits
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getMainHttpClient } from '../../../network/http-client'
import {
  fetchCodexRateLimitsViaBackend,
  supplementCodexUsageWindows
} from './codex-backend-usage-client'
import type { CodexRateLimitFetchOptions } from './codex-rate-limit-fetch-options'
import { abortedCodexRateLimitResult } from './codex-rate-limit-fetch-result'
import {
  consumeCodexRateLimitResetCreditFromBackend,
  supplementCodexRateLimitResetCredits
} from './codex-reset-credit-client'

function requestCodexBackend(url: string, init: RequestInit): Promise<Response> {
  // Keep account authentication explicit; the desktop session may hold unrelated cookies.
  return getMainHttpClient().fetch(url, { ...init, credentials: 'omit' })
}

export function consumeCodexRateLimitResetCredit(options: {
  codexHomePath?: string | null
  idempotencyKey: string
  backendRequestsDisabled?: boolean
}): Promise<CodexRateLimitResetOutcome> {
  if (options.backendRequestsDisabled) {
    return Promise.reject(new Error('Codex usage from ChatGPT is turned off in settings'))
  }
  return consumeCodexRateLimitResetCreditFromBackend(options, requestCodexBackend)
}

export async function supplementBackendMetadata(
  limits: ProviderRateLimits,
  options?: CodexRateLimitFetchOptions
): Promise<ProviderRateLimits> {
  if (options?.backendRequestsDisabled) {
    // Consuming a reset credit needs the backend, so do not offer one.
    const { rateLimitResetCredits: _resetCredits, ...withoutResetCredits } = limits
    return withoutResetCredits
  }
  const withWindows = await supplementCodexUsageWindows(limits, requestCodexBackend, options)
  return supplementCodexRateLimitResetCredits(withWindows, requestCodexBackend, options)
}

export async function fetchBackendUsage(
  options: CodexRateLimitFetchOptions | undefined,
  readUsage = fetchCodexRateLimitsViaBackend
): Promise<ProviderRateLimits | null> {
  if (options?.backendRequestsDisabled) {
    return null
  }
  try {
    const result = await readUsage(requestCodexBackend, options)
    if (options?.signal?.aborted) {
      return abortedCodexRateLimitResult()
    }
    return result?.status === 'ok'
      ? await supplementCodexRateLimitResetCredits(result, requestCodexBackend, options)
      : result
  } catch {
    return options?.signal?.aborted ? abortedCodexRateLimitResult() : null
  }
}
