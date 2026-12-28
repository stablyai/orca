import { createHash } from 'node:crypto'
import type { Session } from 'electron'
import type {
  ProviderRateLimits,
  UsageRateLimitSource
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { NetworkProxySettings } from '#shared/network/network-proxy'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { readFetchResponseTextWithinLimit } from '#shared/network/fetch-response-body'
import { getRateLimitHttpClient } from '../../rate-limit-http-client'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { parseUsageRetryAfterMs } from '../usage-retry-after'
import type { CursorAuthSession } from './cursor-auth'
import {
  cursorSessionCookie,
  cursorSessionCookieValue,
  type CursorSessionToken
} from './cursor-session-token'

export const CURSOR_DASHBOARD_ORIGIN = 'https://cursor.com'
export const CURSOR_USAGE_SUMMARY_URL = `${CURSOR_DASHBOARD_ORIGIN}/api/usage-summary`
export const CURSOR_CURRENT_PERIOD_USAGE_URL = `${CURSOR_DASHBOARD_ORIGIN}/api/dashboard/get-current-period-usage`
export const cursorLegacyUsageUrl = (subject: string): string =>
  `${CURSOR_DASHBOARD_ORIGIN}/api/usage?user=${encodeURIComponent(subject)}`
export const isCursorUsageUrl = (url: string, { subject }: CursorSessionToken): boolean =>
  [
    CURSOR_USAGE_SUMMARY_URL,
    CURSOR_CURRENT_PERIOD_USAGE_URL,
    cursorLegacyUsageUrl(subject)
  ].includes(url)
export const CURSOR_SIGNED_OUT_MESSAGE =
  'No Cursor sign-in on this computer — sign in with Cursor IDE or `cursor-agent login`'
export const CURSOR_EXPIRED_MESSAGE =
  'Cursor sign-in expired — sign in with Cursor IDE or run `cursor-agent login` again'

const CURSOR_SESSION_PARTITION = 'orca-cursor-rate-limit-fetch'
const API_TIMEOUT_MS = 10_000
const CLEANUP_TIMEOUT_MS = 2_000

let partitionLocked = false
const partitionWaiters: (() => void)[] = []

function releaseCursorPartition(): void {
  const next = partitionWaiters.shift()
  if (next) {
    next()
  } else {
    partitionLocked = false
  }
}

async function acquireCursorPartition(signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }
  if (!partitionLocked) {
    partitionLocked = true
    return
  }
  await new Promise<void>((resolve, reject) => {
    const grant = (): void => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }
    const onAbort = (): void => {
      const idx = partitionWaiters.indexOf(grant)
      if (idx !== -1) {
        partitionWaiters.splice(idx, 1)
      }
      reject(new DOMException('Aborted', 'AbortError'))
    }
    partitionWaiters.push(grant)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function clearCursorSessionCookies(cursorSession: Session): Promise<void> {
  // Clear all cookies on this dedicated partition so subdomain (.cursor.com) cookies never leak across accounts.
  await cursorSession.clearStorageData({ storages: ['cookies'] })
}

export type CursorDashboardResponse = {
  status: number
  retryAfter: string | null
  bodyText: string
}

async function readResponsePayload(
  res: Response,
  maxBytes?: number
): Promise<CursorDashboardResponse> {
  const retryAfter = res.headers.get('retry-after')
  if (res.status < 200 || res.status >= 300) {
    // Cancel unused error bodies immediately so large 401/429/5xx payloads are neither buffered nor leaked.
    await res.body?.cancel().catch(() => undefined)
    return { status: res.status, retryAfter, bodyText: '' }
  }
  const bodyText = await (
    maxBytes ? readFetchResponseTextWithinLimit(res, maxBytes) : res.text()
  ).catch(() => '')
  return { status: res.status, retryAfter, bodyText }
}

/**
 * Electron's `session.defaultSession.fetch` strips the forbidden `Cookie` header (#23612).
 * Route through an isolated partition cookie jar on desktop; keep manual `Cookie` on headless Node.
 */
export async function fetchCursorDashboard(
  url: string,
  token: CursorSessionToken,
  options: {
    method?: 'GET' | 'POST'
    signal?: AbortSignal
    timeoutMs?: number
    networkProxySettings?: NetworkProxySettings
    maxBytes?: number
  } = {}
): Promise<CursorDashboardResponse> {
  const method = options.method ?? 'GET'
  const timeoutMs = options.timeoutMs ?? API_TIMEOUT_MS
  const requestSignal = abortSignalWithTimeout(options.signal, timeoutMs)
  const baseHeaders: Record<string, string> = {
    Accept: 'application/json',
    Origin: CURSOR_DASHBOARD_ORIGIN,
    Referer: `${CURSOR_DASHBOARD_ORIGIN}/dashboard`,
    ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {})
  }
  const client = getRateLimitHttpClient()
  if (client.readInMain) {
    const { networkProxySettings: proxy } = options
    return client.readInMain({ provider: 'cursor', url, method, token, proxy }, requestSignal)
  }
  if (!client.partitionSession) {
    const res = await client.fetch(url, {
      redirect: 'manual',
      credentials: 'omit',
      cache: 'no-store',
      headers: { Cookie: cursorSessionCookie(token), ...baseHeaders },
      ...(method === 'POST' ? { method, body: '{}' } : {}),
      signal: requestSignal
    })
    return readResponsePayload(res, options.maxBytes)
  }

  await acquireCursorPartition(requestSignal)
  try {
    if (requestSignal.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
    const cursorSession = client.partitionSession(CURSOR_SESSION_PARTITION)
    await waitForPromiseWithSignal(clearCursorSessionCookies(cursorSession), requestSignal)
    try {
      await waitForPromiseWithSignal(
        cursorSession.cookies.set({
          url: CURSOR_DASHBOARD_ORIGIN,
          name: 'WorkosCursorSessionToken',
          value: cursorSessionCookieValue(token),
          secure: true,
          httpOnly: true,
          path: '/'
        }),
        requestSignal
      )
      const fetchInit: RequestInit = {
        redirect: 'manual',
        credentials: 'include',
        cache: 'no-store',
        headers: baseHeaders,
        ...(method === 'POST' ? { method, body: '{}' } : {}),
        signal: requestSignal
      }
      const res = client.fetchFromPartition
        ? await waitForPromiseWithSignal(
            client.fetchFromPartition(
              CURSOR_SESSION_PARTITION,
              url,
              fetchInit,
              options.networkProxySettings
            ),
            requestSignal
          )
        : await waitForPromiseWithSignal(cursorSession.fetch(url, fetchInit), requestSignal)
      return await waitForPromiseWithSignal(
        readResponsePayload(res, options.maxBytes),
        requestSignal
      )
    } finally {
      await waitForPromiseWithSignal(
        clearCursorSessionCookies(cursorSession).catch(() => undefined),
        AbortSignal.timeout(CLEANUP_TIMEOUT_MS)
      ).catch(() => undefined)
    }
  } finally {
    releaseCursorPartition()
  }
}

export function cursorUsageSource(session: CursorAuthSession): UsageRateLimitSource {
  return session.source === 'desktop' ? 'web' : 'cli'
}

/** Hash the account subject: renderer/mobile snapshots only need equality, not the raw identifier. */
export function cursorAccountFingerprint(session: CursorAuthSession): string {
  return createHash('sha256').update(session.token.subject).digest('hex').slice(0, 12)
}

export function makeCursorRateLimitResult(
  status: ProviderRateLimits['status'],
  error: string | null,
  extra: Partial<ProviderRateLimits> = {}
): ProviderRateLimits {
  return {
    provider: 'cursor',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error,
    status,
    ...extra
  }
}

export type CursorDashboardJsonOutcome =
  | { kind: 'data'; data: unknown }
  | { kind: 'result'; result: ProviderRateLimits; httpStatus?: number }

export async function fetchCursorDashboardJson(
  url: string,
  session: CursorAuthSession,
  signal: AbortSignal | undefined,
  networkProxySettings: NetworkProxySettings | undefined,
  method: 'GET' | 'POST' = 'GET'
): Promise<CursorDashboardJsonOutcome> {
  const source = cursorUsageSource(session)
  const provenance = cursorAccountFingerprint(session)
  const res = await fetchCursorDashboard(url, session.token, {
    method,
    signal,
    networkProxySettings
  })
  const baseMeta = { source, credentialSource: session.source, authProvenance: provenance }
  if (res.status === 401) {
    return {
      kind: 'result',
      httpStatus: 401,
      result: makeCursorRateLimitResult('error', CURSOR_EXPIRED_MESSAGE, {
        usageMetadata: { ...baseMeta, failureKind: 'stale-token' }
      })
    }
  }
  if (res.status === 429) {
    const nowMs = Date.now()
    const retryAfterMs = parseUsageRetryAfterMs(res.retryAfter, nowMs)
    return {
      kind: 'result',
      httpStatus: 429,
      result: makeCursorRateLimitResult('error', 'Cursor usage is rate limited right now', {
        usageMetadata: {
          ...baseMeta,
          failureKind: 'rate-limited',
          ...(retryAfterMs !== null ? { retryAtMs: nowMs + retryAfterMs } : {})
        }
      })
    }
  }
  if (res.status < 200 || res.status >= 300) {
    return {
      kind: 'result',
      httpStatus: res.status,
      result: makeCursorRateLimitResult(
        'error',
        `Cursor usage request failed (HTTP ${res.status})`,
        {
          usageMetadata: { ...baseMeta, failureKind: 'server' }
        }
      )
    }
  }
  try {
    return { kind: 'data', data: JSON.parse(res.bodyText) }
  } catch {
    return {
      kind: 'result',
      result: makeCursorRateLimitResult('error', 'Cursor usage response could not be parsed', {
        usageMetadata: { ...baseMeta, failureKind: 'parse' }
      })
    }
  }
}
