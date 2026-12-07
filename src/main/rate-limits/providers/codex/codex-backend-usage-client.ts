import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isCodexUsageSignInRequired } from '../../../../shared/agent-accounts/codex/codex-auth-errors'
import { abortedCodexRateLimitResult } from './codex-rate-limit-fetch-result'
import { cancelUnreadResponseBody } from '../../../lib/unread-response-body'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import {
  classifyCodexRateLimitWindows,
  CODEX_SESSION_WINDOW_MINUTES,
  CODEX_WEEKLY_WINDOW_MINUTES,
  type CodexRateWindowSnapshot
} from './codex-rate-limit-window-classification'
import {
  CODEX_BACKEND_TIMEOUT_MS,
  getCodexBackendAuthHeaders,
  type CodexBackendRequest
} from './codex-backend-auth'
import type { CodexRateLimitFetchOptions } from './codex-rate-limit-fetch-options'
import {
  mapCodexIndividualLimitWindow,
  mapCodexRateLimitWindow
} from './codex-rate-limit-window-mapper'
import {
  mapBackendRateLimitResetCredits,
  supplementCodexRateLimitResetCredits
} from './codex-reset-credit-client'
import { parseUsageRetryAfterMs } from '../usage-retry-after'

const CODEX_USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage'

type BackendRateLimitWindow = {
  used_percent?: number
  limit_window_seconds?: number
  reset_at?: number
}

type BackendUsageResponse = {
  plan_type?: string
  rate_limit?: {
    primary_window?: BackendRateLimitWindow | null
    secondary_window?: BackendRateLimitWindow | null
  } | null
  spend_control?: {
    individual_limit?: { remaining_percent?: number; reset_at?: number } | null
  } | null
  rate_limit_reset_credits?: Parameters<typeof mapBackendRateLimitResetCredits>[0]
}

function backendWindowToSnapshot(
  raw: BackendRateLimitWindow | null | undefined
): CodexRateWindowSnapshot | null {
  if (!raw) {
    return null
  }
  const limitWindowSeconds = raw.limit_window_seconds
  const windowDurationMins =
    typeof limitWindowSeconds === 'number' &&
    Number.isFinite(limitWindowSeconds) &&
    limitWindowSeconds > 0
      ? Math.ceil(limitWindowSeconds / 60)
      : undefined
  return { usedPercent: raw.used_percent, windowDurationMins, resetsAt: raw.reset_at }
}

function snapshotWindowMinutes(
  snapshot: CodexRateWindowSnapshot | null,
  fallbackWindowMinutes: number
): number {
  const duration = snapshot?.windowDurationMins
  return typeof duration === 'number' && Number.isFinite(duration) && duration > 0
    ? duration
    : fallbackWindowMinutes
}

export async function fetchCodexBackendHomeUsage(
  request: CodexBackendRequest,
  options: CodexRateLimitFetchOptions | undefined,
  readUsage: (
    request: CodexBackendRequest,
    options?: CodexRateLimitFetchOptions
  ) => Promise<ProviderRateLimits | null> = fetchCodexRateLimitsViaBackend
): Promise<ProviderRateLimits | null> {
  try {
    const result = await readUsage(request, options)
    if (options?.signal?.aborted) {
      return abortedCodexRateLimitResult()
    }
    return result?.status === 'ok'
      ? await supplementCodexRateLimitResetCredits(result, request, options)
      : result
  } catch {
    return options?.signal?.aborted ? abortedCodexRateLimitResult() : null
  }
}

/** A CLI signed-out report can be the system login. This home's tokens still name the active account. */
export async function codexHomeUsageWhenCliSignedOut(
  cli: ProviderRateLimits,
  request: CodexBackendRequest,
  options: CodexRateLimitFetchOptions | undefined
): Promise<ProviderRateLimits | null> {
  const signedOut =
    cli.status === 'unavailable' || (cli.status === 'error' && isCodexUsageSignInRequired(cli))
  if (!signedOut) {
    return null
  }
  const backend = await fetchCodexBackendHomeUsage(request, options)
  // Why: a cancelled reset-credit read still returns the usage already fetched.
  if (options?.signal?.aborted) {
    return abortedCodexRateLimitResult()
  }
  return backend?.status === 'ok' ? backend : null
}

export async function fetchCodexRateLimitsViaBackend(
  request: CodexBackendRequest,
  options?: CodexRateLimitFetchOptions
): Promise<ProviderRateLimits | null> {
  const signal = abortSignalWithTimeout(options?.signal, CODEX_BACKEND_TIMEOUT_MS)
  const headers = await getCodexBackendAuthHeaders(options, signal)
  if (!headers || signal.aborted) {
    return null
  }
  return requestCodexBackendUsage(request, headers, signal)
}

/** One usage GET with resolved auth headers; null when the response has no usable reading. */
export async function requestCodexBackendUsage(
  request: CodexBackendRequest,
  headers: Record<string, string>,
  signal: AbortSignal
): Promise<ProviderRateLimits | null> {
  const response = await request(CODEX_USAGE_URL, { headers, signal })
  if (!response.ok) {
    await cancelUnreadResponseBody(response)
    if (response.status === 429) {
      const now = Date.now()
      const retryAfter = parseUsageRetryAfterMs(response.headers.get('retry-after'), now)
      return {
        provider: 'codex',
        session: null,
        weekly: null,
        updatedAt: now,
        error: 'Codex usage is temporarily rate limited.',
        status: 'error',
        usageMetadata: {
          source: 'web',
          failureKind: 'rate-limited',
          ...(retryAfter !== null ? { retryAtMs: now + retryAfter } : {})
        }
      }
    }
    if (response.status === 401) {
      return {
        provider: 'codex',
        session: null,
        weekly: null,
        updatedAt: Date.now(),
        error: `GET ${CODEX_USAGE_URL} failed: 401 Unauthorized`,
        status: 'error',
        usageMetadata: { source: 'web', failureKind: 'stale-token' }
      }
    }
    return null
  }
  const payload = (await response.json()) as BackendUsageResponse
  if (typeof payload.plan_type !== 'string') {
    return null
  }
  const classified = classifyCodexRateLimitWindows({
    primary: backendWindowToSnapshot(payload.rate_limit?.primary_window),
    secondary: backendWindowToSnapshot(payload.rate_limit?.secondary_window)
  })
  const session = mapCodexRateLimitWindow(
    classified.session,
    snapshotWindowMinutes(classified.session, CODEX_SESSION_WINDOW_MINUTES)
  )
  const weekly = mapCodexRateLimitWindow(
    classified.weekly,
    snapshotWindowMinutes(classified.weekly, CODEX_WEEKLY_WINDOW_MINUTES)
  )
  const individualLimit = payload.spend_control?.individual_limit
  // Why: match the app-server mapping so an RPC fallback does not drop the monthly meter.
  const monthly =
    session || weekly
      ? null
      : mapCodexIndividualLimitWindow({
          remainingPercent: individualLimit?.remaining_percent,
          resetsAt: individualLimit?.reset_at
        })
  return {
    provider: 'codex',
    session,
    weekly,
    monthly,
    planType: payload.plan_type,
    ...(payload.rate_limit_reset_credits !== undefined
      ? {
          rateLimitResetCredits:
            mapBackendRateLimitResetCredits(payload.rate_limit_reset_credits) ?? null
        }
      : {}),
    updatedAt: Date.now(),
    error: null,
    status: 'ok'
  }
}

export async function supplementCodexUsageWindows(
  limits: ProviderRateLimits,
  request: CodexBackendRequest,
  options?: CodexRateLimitFetchOptions
): Promise<ProviderRateLimits> {
  // Why: app-servers that omit individualLimit report no window for spend-capped seats (#8664).
  if (options?.signal?.aborted || limits.status !== 'ok' || limits.session || limits.monthly) {
    return limits
  }
  try {
    const backend = await fetchCodexRateLimitsViaBackend(request, options)
    if (backend?.status !== 'ok') {
      return limits
    }
    const rateLimitResetCredits = backend.rateLimitResetCredits ?? limits.rateLimitResetCredits
    const planType = backend.planType ?? limits.planType
    if (!backend.session) {
      const monthly = limits.weekly ? null : backend.monthly
      return !monthly &&
        rateLimitResetCredits === limits.rateLimitResetCredits &&
        planType === limits.planType
        ? limits
        : { ...limits, monthly, rateLimitResetCredits, planType }
    }
    return {
      ...limits,
      session: backend.session,
      weekly: backend.weekly ?? limits.weekly,
      planType,
      ...(rateLimitResetCredits !== undefined ? { rateLimitResetCredits } : {}),
      updatedAt: backend.updatedAt
    }
  } catch {
    return limits
  }
}
