import {
  DesktopUsageHttpFetchParamsSchema,
  DesktopUsageReadingSchema,
  DESKTOP_USAGE_HTTP_FETCH_METHOD,
  DESKTOP_USAGE_READING_METHOD,
  type DesktopHttpFetchResult,
  type DesktopUsageReading
} from '#shared/backend/desktop-http-contract'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { NetworkProxySettings } from '#shared/network/network-proxy'
import { readFetchResponseTextWithinLimit } from '#shared/network/fetch-response-body'
import { abortSignalWithTimeout } from '../lib/abort-signal-with-timeout'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import { createDesktopHttpRelayFetch } from '../backend/desktop-http-relay-client'
import { getMainHttpClient, type MainHttpFetchInit } from '../network/http-client'
import {
  clearMiniMaxSessionCookieJar,
  getMiniMaxEndpointUrl,
  MINIMAX_SESSION_PARTITION
} from '../rate-limits/providers/minimax/minimax-request-context'
import { OPENCODE_SESSION_PARTITION } from '../rate-limits/providers/opencode-go/opencode-go-request-session'
import {
  zcodeCustomerInfoUrl,
  zcodeTeamQuotaUrl
} from '../rate-limits/providers/zcode/zcode-team-plan'
import { resolveUsageCredentials } from '../rate-limits/providers/zcode/zcode-usage-credentials'
import {
  CLAUDE_OAUTH_USAGE_URL,
  FIXED_USAGE_URLS,
  OPENCODE_GO_USAGE_API_URL,
  type RateLimitHttpClient
} from '../rate-limits/rate-limit-http-client'
import { readRelayedResponse, waitForSavedProxyAppliedForRun } from './desktop-http-relay'

const MAX_REPLY_BYTES = 2 * 1024 * 1024
const MAX_ERROR_BYTES = 64 * 1024
const ERROR_BODY_TIMEOUT_MS = 2_000
// The only callers that read an error body; every other refusal is dropped unread, as in normal mode.
const ERROR_BODY_URLS = new Set([CLAUDE_OAUTH_USAGE_URL, OPENCODE_GO_USAGE_API_URL])

// Each fetcher's own request limits apply inside these, which also end a stuck session set-up or clean-up.
const MINIMAX_LIMIT_MS = 17_000
const OPENCODE_LIMIT_MS = 60_000
const CLEAR_LIMIT_MS = 2_000

function isUsageUrl(url: string): boolean {
  if (FIXED_USAGE_URLS.has(url)) {
    return true
  }
  // ZCode keys name one of several sites; its own credential check knows which.
  const quotaUrl = resolveUsageCredentials('any', url, '')?.quotaUrl
  return quotaUrl
    ? [quotaUrl, zcodeTeamQuotaUrl(quotaUrl), zcodeCustomerInfoUrl(quotaUrl)].includes(url)
    : [getMiniMaxEndpointUrl('overseas'), getMiniMaxEndpointUrl('cn')].includes(url)
}

async function readReply(response: Response, url: string): Promise<DesktopHttpFetchResult> {
  if (response.ok) {
    return readRelayedResponse(response, MAX_REPLY_BYTES)
  }
  let body = ''
  if (ERROR_BODY_URLS.has(url)) {
    body = await waitForPromiseWithSignal(
      readFetchResponseTextWithinLimit(response, MAX_ERROR_BYTES),
      AbortSignal.timeout(ERROR_BODY_TIMEOUT_MS)
    ).catch(() => '')
  } else {
    void cancelUnreadResponseBody(response)
  }
  const { status, statusText, redirected } = response
  const headers = [...response.headers.entries()]
  return { status, statusText, url, redirected, headers, body, bodyEncoding: 'text' }
}

/** Sends one of the backend's usage requests on main's Chromium session, to a known usage address only. */
export async function relayUsageHttpFetch(
  rawParams: unknown,
  signal: AbortSignal
): Promise<DesktopHttpFetchResult> {
  const { request, proxy } = DesktopUsageHttpFetchParamsSchema.parse(rawParams)
  const { url, method, headers, body, redirect } = request
  const client = getMainHttpClient()
  // Only a Claude account names its own proxy, and it never falls back to the app-wide route.
  const proxyAllowed = url === CLAUDE_OAUTH_USAGE_URL && client.fetchThroughProxy !== undefined
  if (!isUsageUrl(url) || (proxy && !proxyAllowed)) {
    throw new Error('This usage address is not allowed.')
  }
  if (new Headers(headers).has('cookie')) {
    throw new Error('Usage requests cannot carry cookies.')
  }
  await waitForSavedProxyAppliedForRun(signal)
  const controller = new AbortController()
  const init: RequestInit = {
    method,
    headers,
    body,
    redirect,
    credentials: 'omit',
    signal: AbortSignal.any([signal, controller.signal])
  }
  try {
    const response =
      proxy && client.fetchThroughProxy
        ? await client.fetchThroughProxy(proxy, url, init)
        : await client.fetch(url, init)
    const reply = await readReply(response, url)
    return { ...reply, headers: reply.headers.filter(([name]) => name !== 'set-cookie') }
  } finally {
    // Cancelling the web body alone can leave Chromium's native request unfinished.
    controller.abort()
  }
}

const partitionsInUse = new Set<string>()

/** Ends with the backend or at the limit; a partition whose work is still stuck is never handed to the next reading. */
async function runInOwnPartition<T>(
  base: string,
  limitMs: number,
  backendSignal: AbortSignal,
  run: (own: { partition: string; signal: AbortSignal }) => Promise<T>
): Promise<T> {
  const signal = abortSignalWithTimeout(backendSignal, limitMs)
  await waitForSavedProxyAppliedForRun(signal)
  let partition = base
  for (let next = 2; partitionsInUse.has(partition); next += 1) {
    partition = `${base}-${next}`
  }
  partitionsInUse.add(partition)
  const work = run({ partition, signal }).finally(() => partitionsInUse.delete(partition))
  return waitForPromiseWithSignal(work, signal)
}

/** Runs one cookie or Kimi reading for the backend with the functions normal mode uses. */
export async function relayUsageReading(rawParams: unknown, signal: AbortSignal): Promise<unknown> {
  const reading = DesktopUsageReadingSchema.parse(rawParams)
  if (reading.provider === 'minimax') {
    const { fetchMiniMaxRateLimits } =
      await import('../rate-limits/providers/minimax/minimax-fetcher')
    return runInOwnPartition(MINIMAX_SESSION_PARTITION, MINIMAX_LIMIT_MS, signal, (own) =>
      fetchMiniMaxRateLimits({ ...reading, ...own })
    )
  }
  if (reading.provider === 'minimax-clear') {
    return runInOwnPartition(MINIMAX_SESSION_PARTITION, CLEAR_LIMIT_MS, signal, (own) =>
      clearMiniMaxSessionCookieJar(own.partition)
    )
  }
  if (reading.provider === 'opencode-go') {
    const { fetchOpenCodeGoRateLimits } =
      await import('../rate-limits/providers/opencode-go/opencode-go-usage-fetcher')
    const { cookie, workspaceIdOverride, proxy } = reading
    return runInOwnPartition(OPENCODE_SESSION_PARTITION, OPENCODE_LIMIT_MS, signal, (own) =>
      fetchOpenCodeGoRateLimits(cookie, workspaceIdOverride, proxy, own.signal, own.partition)
    )
  }
  if (reading.provider === 'kimi') {
    const { fetchKimiRateLimits } = await import('../rate-limits/providers/kimi/kimi-fetcher')
    const { resolveKimiHome } = await import('../kimi/kimi-runtime-home')
    await waitForSavedProxyAppliedForRun(abortSignalWithTimeout(signal, MINIMAX_LIMIT_MS))
    return fetchKimiRateLimits({ home: await resolveKimiHome(reading), signal })
  }
  const { CURSOR_DASHBOARD_ORIGIN, fetchCursorDashboard } =
    await import('../rate-limits/providers/cursor/cursor-request-session')
  const { url, token, method, proxy: networkProxySettings } = reading
  if (new URL(url).origin !== CURSOR_DASHBOARD_ORIGIN) {
    throw new Error('This usage address is not allowed.')
  }
  await waitForSavedProxyAppliedForRun(signal)
  const maxBytes = MAX_REPLY_BYTES
  return fetchCursorDashboard(url, token, { method, signal, networkProxySettings, maxBytes })
}

/** The backend end: usage requests go out through the two handlers above, in main. */
export function createDesktopRateLimitHttpClient(
  call: (method: string, params: unknown, signal?: AbortSignal) => Promise<unknown>,
  lifetime: AbortSignal
): RateLimitHttpClient {
  const send = async (url: string, init: MainHttpFetchInit = {}, proxy?: NetworkProxySettings) => {
    init.beforeSend?.()
    return createDesktopHttpRelayFetch(
      (method, request, signal) => call(method, { request, proxy }, signal),
      DESKTOP_USAGE_HTTP_FETCH_METHOD,
      lifetime
    )(url, init)
  }
  return {
    fetch: (url, init) => send(url, init),
    appliesConfiguredProxy: true,
    fetchThroughProxy: (proxy, url, init) => send(url, init, proxy),
    proxySession: () => null,
    readInMain: async <T>(reading: DesktopUsageReading, signal?: AbortSignal) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: main is the same build and returns what the function named by `provider` returns.
      (await call(
        DESKTOP_USAGE_READING_METHOD,
        reading,
        signal ? AbortSignal.any([signal, lifetime]) : lifetime
      )) as T
  }
}
