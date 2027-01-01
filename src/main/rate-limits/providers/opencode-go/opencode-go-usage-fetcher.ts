import { cookieLimitReader } from '../../cookie-limit-reader'
import type { Session } from 'electron'
import {
  FetchResponseBodyTooLargeError,
  readFetchResponseTextWithinLimit
} from '#shared/network/fetch-response-body'
import type { NetworkProxySettings } from '#shared/network/network-proxy'
import type {
  ExtraUsageBalance,
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  clearOpenCodeSessionCookies,
  createOpenCodeRequestSession,
  OPENCODE_BASE_URL
} from './opencode-go-request-session'
import {
  isOpenCodeGoExplicitNoAccessPayload,
  isOpenCodeWorkspaceId,
  makeOpenCodeGoZenBalance,
  parseOpenCodeGoBillingStatusPayload,
  parseOpenCodeGoStatusPayload,
  parseOpenCodeGoWorkspaceIds
} from './opencode-go-status-parsing'
import { classifyThrownUsageRequestError } from '../usage-request-failure-kind'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'

const OPENCODE_WORKSPACES_URL = `${OPENCODE_BASE_URL}/console/api/orgs`
const OPENCODE_GO_STATUS_URL = `${OPENCODE_BASE_URL}/console/api/go/status`
const OPENCODE_BILLING_STATUS_URL = `${OPENCODE_BASE_URL}/console/api/billing/status`
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const API_TIMEOUT_MS = 15_000
const OPTIONAL_BILLING_TIMEOUT_MS = 5_000
const CONSOLE_SESSION_REJECTED_ERROR =
  'Usage fetch failed (401) — paste the full Cookie header including __Host-console_session (auth alone is not enough)'

// Send only known auth cookies: console usage and workspace lookup use __Host-console_session (legacy auth kept for older accounts).
const AUTH_COOKIE_NAMES = new Set(['auth', '__Host-auth', '__Host-console_session'])

// Accept pasted token values without requiring the cookie name.
export function normalizeCookieInput(raw: string): string {
  // A header line copied from DevTools starts with its name.
  const trimmed = raw.trim().replace(/^Cookie:\s*/i, '')
  if (!trimmed) {
    return trimmed
  }
  if (trimmed.includes(';') || /^(?:auth|__Host-auth|__Host-console_session)=/i.test(trimmed)) {
    return trimmed
  }
  // Fe26.2 seals are legacy auth values; malformed values must fail predictably.
  if (trimmed.startsWith('Fe26.2**')) {
    return `auth=${trimmed}`
  }
  if (/^[a-zA-Z0-9.\-_]+$/.test(trimmed)) {
    return `__Host-console_session=${trimmed}`
  }
  return trimmed
}

function parseAuthCookies(raw: string): { name: string; value: string }[] {
  return raw
    .split(';')
    .map((p) => p.trim())
    .map((pair) => {
      const eq = pair.indexOf('=')
      if (eq === -1) {
        return null
      }
      const name = pair.slice(0, eq).trim()
      const value = pair.slice(eq + 1).trim()
      return AUTH_COOKIE_NAMES.has(name) && value ? { name, value } : null
    })
    .filter((pair): pair is { name: string; value: string } => pair !== null)
}

export async function fetchOpenCodeGoRateLimits(
  cookie: string,
  workspaceIdOverride?: string,
  networkProxySettings?: NetworkProxySettings,
  signal?: AbortSignal,
  desktop?: { partition: string; setDeadline: (ms?: number) => void }
): Promise<ProviderRateLimits> {
  if (signal?.aborted) {
    return makeOpenCodeUnavailable('OpenCode Go usage request cancelled')
  }
  const normalizedCookie = normalizeCookieInput(cookie)

  if (!normalizedCookie) {
    return makeOpenCodeUnavailable('Session cookie not configured')
  }

  // Exclude unrelated session data from requests.
  const authCookies = parseAuthCookies(normalizedCookie)
  if (authCookies.length === 0) {
    return makeOpenCodeError(
      'No auth cookie found — paste the full Cookie header from opencode.ai DevTools'
    )
  }

  if (cookieLimitReader) {
    return cookieLimitReader(
      { provider: 'opencode-go', cookie, workspaceIdOverride, proxy: networkProxySettings },
      signal
    ).catch(() =>
      signal?.aborted
        ? makeOpenCodeUnavailable('OpenCode Go usage request cancelled')
        : makeOpenCodeError('OpenCode Go usage request failed', 'network')
    )
  }

  // Chromium may reject manual Cookie headers on Windows; use an isolated jar for normal auth attachment.
  let openCodeSession: Session
  try {
    openCodeSession = await createOpenCodeRequestSession(
      authCookies,
      networkProxySettings,
      desktop?.partition,
      desktop ? signal : undefined
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    return makeOpenCodeError(safeMessage(message))
  }

  function safeMessage(message: string): string {
    return desktop && authCookies.some(({ value }) => message.includes(value))
      ? 'OpenCode Go usage request failed'
      : message
  }

  try {
    desktop?.setDeadline()
    const result = await fetchOpenCodeGoRateLimitsWithSession(
      openCodeSession,
      workspaceIdOverride,
      signal
    )
    if (result.error) {
      result.error = safeMessage(result.error)
    }
    return result
  } finally {
    desktop?.setDeadline(2_000)
    await clearOpenCodeSessionCookies(openCodeSession).catch((error: unknown) => {
      console.warn(
        '[opencode-go] failed to clear session cookie jar after fetch',
        desktop ? undefined : error
      )
    })
  }
}

function makeOpenCodeUnavailable(error: string): ProviderRateLimits {
  return {
    provider: 'opencode-go',
    session: null,
    weekly: null,
    monthly: null,
    updatedAt: Date.now(),
    error,
    status: 'unavailable'
  }
}

async function readConsoleResponse(response: Response): Promise<string> {
  try {
    return await readFetchResponseTextWithinLimit(response, MAX_RESPONSE_BYTES)
  } catch (error) {
    if (error instanceof FetchResponseBodyTooLargeError) {
      // Let each parser keep its existing unreadable-response behavior.
      return ''
    }
    throw error
  }
}

function startOptionalBillingFetch(
  openCodeSession: Session,
  workspaceId: string,
  callerSignal?: AbortSignal
) {
  const abortController = new AbortController()
  const fetchSignal = callerSignal
    ? AbortSignal.any([callerSignal, abortController.signal])
    : abortController.signal
  const promise = (async (): Promise<ExtraUsageBalance> => {
    const timeout = setTimeout(() => abortController.abort(), OPTIONAL_BILLING_TIMEOUT_MS)
    try {
      const response = await openCodeSession.fetch(OPENCODE_BILLING_STATUS_URL, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Origin: OPENCODE_BASE_URL,
          Referer: `${OPENCODE_BASE_URL}/console/${workspaceId}/billing`,
          'x-org-id': workspaceId
        },
        signal: fetchSignal
      })
      if (!response.ok) {
        abortController.abort()
        return makeOpenCodeGoZenBalance(null, 'refresh-failed')
      }
      const balance = parseOpenCodeGoBillingStatusPayload(await readConsoleResponse(response))
      return makeOpenCodeGoZenBalance(balance, balance === null ? 'billing-unavailable' : null)
    } catch {
      return makeOpenCodeGoZenBalance(null, 'refresh-failed')
    } finally {
      clearTimeout(timeout)
    }
  })()
  return { promise, abort: () => abortController.abort() }
}

function makeOpenCodeError(
  error: string,
  failureKind?: UsageRateLimitFailureKind
): ProviderRateLimits {
  return {
    provider: 'opencode-go',
    session: null,
    weekly: null,
    monthly: null,
    updatedAt: Date.now(),
    error,
    status: 'error',
    ...(failureKind ? { usageMetadata: { failureKind } } : {})
  }
}

async function fetchOpenCodeGoRateLimitsWithSession(
  openCodeSession: Session,
  workspaceIdOverride?: string,
  signal?: AbortSignal
): Promise<ProviderRateLimits> {
  if (signal?.aborted) {
    return makeOpenCodeUnavailable('OpenCode Go usage request cancelled')
  }
  let ids: string[] = []
  const override = workspaceIdOverride?.trim()

  if (override) {
    if (!isOpenCodeWorkspaceId(override)) {
      return makeOpenCodeError(
        'Invalid workspace ID format: must match ^(org|wrk|wk)_[A-Za-z0-9]+$'
      )
    }
    ids = [override]
  } else {
    try {
      // User-level list, so no x-org-id is needed.
      const workspacesRes = await openCodeSession.fetch(OPENCODE_WORKSPACES_URL, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Origin: OPENCODE_BASE_URL,
          Referer: `${OPENCODE_BASE_URL}/console`
        },
        redirect: 'error',
        signal: abortSignalWithTimeout(signal, API_TIMEOUT_MS)
      })

      if (!workspacesRes.ok) {
        return makeOpenCodeError(
          workspacesRes.status === 401
            ? CONSOLE_SESSION_REJECTED_ERROR
            : `Workspaces fetch failed (${workspacesRes.status})`
        )
      }

      ids = parseOpenCodeGoWorkspaceIds(await readConsoleResponse(workspacesRes))
    } catch (err) {
      if (signal?.aborted) {
        return makeOpenCodeUnavailable('OpenCode Go usage request cancelled')
      }
      const message = err instanceof Error ? err.message : 'Unknown error'
      return makeOpenCodeError(message, classifyThrownUsageRequestError(err))
    }
  }

  if (ids.length === 0) {
    return makeOpenCodeError(
      'No workspace found for this cookie — add an OpenCode Go API key (or run /connect in OpenCode), or set a Workspace ID override'
    )
  }

  // Legacy workspace Go pages redirect to login; JSON usage uses console session auth and x-org-id.
  let lastFailure: ProviderRateLimits | null = null
  let balanceOnlyResult: ProviderRateLimits | null = null
  for (const candidateId of ids) {
    if (signal?.aborted) {
      return makeOpenCodeUnavailable('OpenCode Go usage request cancelled')
    }
    let billingTask: ReturnType<typeof startOptionalBillingFetch> | null = null
    try {
      const statusPromise = openCodeSession.fetch(OPENCODE_GO_STATUS_URL, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Origin: OPENCODE_BASE_URL,
          Referer: `${OPENCODE_BASE_URL}/console/${candidateId}/go`,
          'x-org-id': candidateId
        },
        signal: abortSignalWithTimeout(signal, API_TIMEOUT_MS)
      })
      billingTask = startOptionalBillingFetch(openCodeSession, candidateId, signal)
      const statusRes = await statusPromise
      if (!statusRes.ok) {
        billingTask.abort()
        await billingTask.promise
        lastFailure = makeOpenCodeError(
          statusRes.status === 401
            ? CONSOLE_SESSION_REJECTED_ERROR
            : `Usage fetch failed (${statusRes.status})`
        )
        continue
      }

      const statusText = await readConsoleResponse(statusRes)
      const parsed = parseOpenCodeGoStatusPayload(statusText)
      const explicitNoAccess = isOpenCodeGoExplicitNoAccessPayload(statusText)
      if (!parsed && !explicitNoAccess) {
        billingTask.abort()
        await billingTask.promise
        lastFailure = makeOpenCodeError('Could not parse usage data')
        continue
      }

      const balance = await billingTask.promise
      if (signal?.aborted) {
        return makeOpenCodeUnavailable('OpenCode Go usage request cancelled')
      }
      if (parsed) {
        return {
          provider: 'opencode-go',
          session: parsed.session,
          weekly: parsed.weekly,
          monthly: parsed.monthly,
          extraUsage: balance,
          updatedAt: Date.now(),
          error: null,
          status: 'ok'
        }
      }
      if (balance.balance !== null) {
        balanceOnlyResult ??= {
          provider: 'opencode-go',
          session: null,
          weekly: null,
          monthly: null,
          extraUsage: balance,
          updatedAt: Date.now(),
          error: null,
          status: 'ok'
        }
      } else {
        lastFailure = makeOpenCodeError('Could not parse usage data')
      }
    } catch (err) {
      if (billingTask) {
        billingTask.abort()
        await billingTask.promise
      }
      if (signal?.aborted) {
        return makeOpenCodeUnavailable('OpenCode Go usage request cancelled')
      }
      const message = err instanceof Error ? err.message : 'Unknown error'
      lastFailure = makeOpenCodeError(message, classifyThrownUsageRequestError(err))
    }
  }

  if (signal?.aborted) {
    return makeOpenCodeUnavailable('OpenCode Go usage request cancelled')
  }
  const settled = balanceOnlyResult ?? lastFailure
  return settled ?? makeOpenCodeError('Could not parse usage data from any available workspace')
}
