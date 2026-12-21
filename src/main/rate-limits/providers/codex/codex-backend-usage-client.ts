import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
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
import { mapCodexCredits } from './codex-credit-balance'
import {
  mapCodexIndividualLimitWindow,
  mapCodexRateLimitWindow,
  codexWindowProbe,
  discardCodexProbe,
  codexDenials,
  carryCodexDenials,
  recordCodexDenials,
  recordCodexWindowProbe,
  startCodexObservation
} from './codex-rate-limit-window-mapper'
import { mapBackendRateLimitResetCredits } from './codex-reset-credit-client'
import { parseUsageRetryAfterMs } from '../usage-retry-after'

const CODEX_USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage'

type BackendRateLimitWindow = {
  used_percent?: number
  limit_window_seconds?: number
  reset_at?: number
}

type BackendUsageResponse = {
  plan_type?: string
  additional_rate_limits?: unknown[] | null
  rate_limit?: {
    allowed?: boolean
    limit_reached?: boolean
    primary_window?: BackendRateLimitWindow | null
    secondary_window?: BackendRateLimitWindow | null
  } | null
  spend_control?: {
    individual_limit?: { remaining_percent?: number; reset_at?: number } | null
  } | null
  credits?: { has_credits?: boolean; unlimited?: boolean; balance?: string | number } | null
  rate_limit_reset_credits?: Parameters<typeof mapBackendRateLimitResetCredits>[0]
}

function backendWindowToSnapshot(
  raw: BackendRateLimitWindow | null | undefined,
  display = true
): CodexRateWindowSnapshot | null {
  if (!raw) {
    return null
  }
  const limitWindowSeconds = raw.limit_window_seconds
  const windowDurationMins =
    typeof limitWindowSeconds === 'number' &&
    Number.isFinite(limitWindowSeconds) &&
    limitWindowSeconds > 0
      ? display
        ? Math.ceil(limitWindowSeconds / 60)
        : limitWindowSeconds / 60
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
  const observation = startCodexObservation()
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
  const rate = payload.rate_limit
  const raw = {
    primary: backendWindowToSnapshot(rate?.primary_window),
    secondary: backendWindowToSnapshot(rate?.secondary_window)
  }
  const classified = classifyCodexRateLimitWindows(raw)
  const session = mapCodexRateLimitWindow(
    classified.session,
    snapshotWindowMinutes(classified.session, CODEX_SESSION_WINDOW_MINUTES)
  )
  const weekly = mapCodexRateLimitWindow(
    classified.weekly,
    snapshotWindowMinutes(classified.weekly, CODEX_WEEKLY_WINDOW_MINUTES)
  )
  const individualLimit = payload.spend_control?.individual_limit
  const refused = rate?.allowed === false || rate?.limit_reached === true
  if (
    !refused &&
    !individualLimit &&
    !payload.additional_rate_limits?.length &&
    [rate?.primary_window, rate?.secondary_window].every(
      (w) =>
        w == null ||
        (typeof w.limit_window_seconds === 'number' && w.limit_window_seconds % 60 === 0)
    )
  ) {
    recordCodexWindowProbe(raw, session, weekly, observation)
  }
  const extraUsage = mapCodexCredits({
    hasCredits: payload.credits?.has_credits,
    unlimited: payload.credits?.unlimited,
    balance: payload.credits?.balance
  })
  // Why: match the app-server mapping so an RPC fallback does not drop the monthly meter.
  const monthly =
    session || weekly
      ? null
      : mapCodexIndividualLimitWindow({
          remainingPercent: individualLimit?.remaining_percent,
          resetsAt: individualLimit?.reset_at
        })
  return recordCodexDenials(
    {
      provider: 'codex',
      session,
      weekly,
      monthly,
      planType: payload.plan_type,
      ...(extraUsage ? { extraUsage } : {}),
      ...(payload.rate_limit_reset_credits !== undefined
        ? {
            rateLimitResetCredits:
              mapBackendRateLimitResetCredits(payload.rate_limit_reset_credits) ?? null
          }
        : {}),
      updatedAt: Date.now(),
      error: null,
      status: 'ok'
    },
    {
      primary: backendWindowToSnapshot(rate?.primary_window, false),
      secondary: backendWindowToSnapshot(rate?.secondary_window, false)
    },
    refused,
    observation
  )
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
  const prior = codexWindowProbe(limits)
  // A successful RPC may remain useful for display even if the later usage read contradicts it.
  discardCodexProbe(limits)
  try {
    const backend = await fetchCodexRateLimitsViaBackend(request, options)
    if (backend?.status !== 'ok') {
      const retryAtMs = backend?.usageMetadata?.retryAtMs
      if (backend?.usageMetadata?.failureKind === 'rate-limited' && !retryAtMs) {
        return carryCodexDenials({ ...backend, weekly: limits.weekly }, limits)
      }
      return retryAtMs
        ? carryCodexDenials(
            { ...limits, usageMetadata: { ...limits.usageMetadata, retryAtMs } },
            limits
          )
        : limits
    }
    const next = codexWindowProbe(backend)
    const coherent =
      prior &&
      next &&
      next.startedAt >= limits.updatedAt &&
      backend.weekly &&
      limits.weekly &&
      backend.weekly.usedPercent === limits.weekly.usedPercent &&
      backend.weekly.resetsAt === limits.weekly.resetsAt
    if (coherent && next && prior) {
      next.startedAt = prior.startedAt
      next.order = prior.order
    } else {
      discardCodexProbe(backend)
    }
    const merged = (result: ProviderRateLimits) => carryCodexDenials(result, limits, backend)
    const rateLimitResetCredits = backend.rateLimitResetCredits ?? limits.rateLimitResetCredits
    const planType = backend.planType ?? limits.planType
    if (!backend.session) {
      const monthly = limits.weekly ? null : backend.monthly
      const denied = backend.weekly && codexDenials.has(backend)
      if (
        !coherent &&
        !denied &&
        !monthly &&
        rateLimitResetCredits === limits.rateLimitResetCredits &&
        planType === limits.planType
      ) {
        return merged(limits)
      }
      return merged({
        ...limits,
        monthly,
        rateLimitResetCredits,
        planType,
        ...((coherent || denied) && { weekly: backend.weekly, updatedAt: backend.updatedAt })
      })
    }
    return merged({
      ...limits,
      session: backend.session,
      weekly: backend.weekly ?? limits.weekly,
      planType,
      ...(rateLimitResetCredits !== undefined ? { rateLimitResetCredits } : {}),
      updatedAt: backend.updatedAt
    })
  } catch {
    return limits
  }
}
