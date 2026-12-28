import {
  DESKTOP_HTTP_DEFAULT_MAX_BYTES,
  DESKTOP_RATE_LIMIT_HTTP_FETCH_METHOD,
  DESKTOP_RATE_LIMIT_HTTP_MAX_BYTES,
  DesktopHttpFetchResultSchema,
  type DesktopHttpFetchParams,
  type DesktopHttpFetchResult,
  type DesktopRateLimitHttpParams
} from '#shared/backend/desktop-http-contract'
import type { NetworkProxySettings } from '#shared/network/network-proxy'
import type { MainHttpFetchInit } from '../network/http-client'
import type { RateLimitHttpClient } from '../rate-limits/rate-limit-http-client'

type ControlCall = (method: string, params: unknown, signal?: AbortSignal) => Promise<unknown>

const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304])

function responseFromDesktopHttpResult(result: DesktopHttpFetchResult): Response {
  const body = NULL_BODY_STATUSES.has(result.status)
    ? null
    : result.bodyEncoding === 'text'
      ? result.body
      : Buffer.from(result.body, 'base64')
  const response = new Response(body, {
    status: result.status,
    statusText: result.statusText,
    headers: result.headers
  })
  Object.defineProperties(response, {
    url: { value: result.url },
    redirected: { value: result.redirected }
  })
  return response
}

function combineSignal(signal: AbortSignal | null | undefined, lifetime: AbortSignal): AbortSignal {
  return signal ? AbortSignal.any([signal, lifetime]) : lifetime
}

function normalizeOptionalProxy(
  proxy: NetworkProxySettings | undefined
): { httpProxyUrl?: string; httpProxyBypassRules?: string } | undefined {
  if (!proxy) {
    return undefined
  }
  const normalized: { httpProxyUrl?: string; httpProxyBypassRules?: string } = {}
  if (typeof proxy.httpProxyUrl === 'string') {
    normalized.httpProxyUrl = proxy.httpProxyUrl
  }
  if (typeof proxy.httpProxyBypassRules === 'string') {
    normalized.httpProxyBypassRules = proxy.httpProxyBypassRules
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined
}

/** Rebuilds a fetch Response from main's buffered reply so callers keep their Response code paths. */
export function createDesktopHttpRelayFetch(
  call: ControlCall,
  method: string,
  lifetime: AbortSignal
): (url: string, init: RequestInit, maxBytes?: number) => Promise<Response> {
  return async (url, init, maxBytes) => {
    if (init.body != null && typeof init.body !== 'string') {
      throw new TypeError('Only text request bodies can be sent through Orca.')
    }
    const params: DesktopHttpFetchParams = {
      url,
      method: init.method ?? 'GET',
      headers: [...new Headers(init.headers).entries()],
      body: init.body ?? null,
      redirect: init.redirect ?? 'follow',
      maxBytes: Math.min(maxBytes ?? DESKTOP_HTTP_DEFAULT_MAX_BYTES, DESKTOP_HTTP_DEFAULT_MAX_BYTES)
    }
    const result = DesktopHttpFetchResultSchema.parse(
      await call(method, params, combineSignal(init.signal, lifetime))
    )
    return responseFromDesktopHttpResult(result)
  }
}

/** Relays rate-limit requests (plain, per-account proxy, and provider cookie partitions) through main. */
export function createDesktopRateLimitHttpClient(
  call: ControlCall,
  lifetime: AbortSignal
): RateLimitHttpClient {
  const sendPlain = async (
    url: string,
    init: MainHttpFetchInit | undefined,
    proxy?: NetworkProxySettings
  ): Promise<Response> => {
    if (init?.body != null && typeof init.body !== 'string') {
      throw new TypeError('Only text request bodies can be sent through Orca.')
    }
    const method = (init?.method ?? 'GET').toUpperCase()
    if (method !== 'GET' && method !== 'POST') {
      throw new TypeError(`Unsupported rate-limit HTTP method: ${method}`)
    }
    // Run admission/cancellation hooks synchronously in the backend right before crossing to main.
    init?.beforeSend?.()
    const params: DesktopRateLimitHttpParams = {
      kind: 'plain',
      url,
      method,
      headers: [...new Headers(init?.headers).entries()],
      body: init?.body ?? null,
      redirect: init?.redirect ?? 'follow',
      maxBytes: DESKTOP_RATE_LIMIT_HTTP_MAX_BYTES,
      ...(proxy ? { proxy: normalizeOptionalProxy(proxy) } : {})
    }
    const result = DesktopHttpFetchResultSchema.parse(
      await call(
        DESKTOP_RATE_LIMIT_HTTP_FETCH_METHOD,
        params,
        combineSignal(init?.signal, lifetime)
      )
    )
    return responseFromDesktopHttpResult(result)
  }

  return {
    fetch: (url, init) => sendPlain(url, init),
    appliesConfiguredProxy: true,
    fetchThroughProxy: (proxy, url, init) => sendPlain(url, init, proxy),
    proxySession: () => null,
    sessionCookieSupported: true,
    fetchMiniMaxWithCookie: async ({ mode, cookie, endpoint, groupId, signal }) => {
      const params: DesktopRateLimitHttpParams = {
        kind: 'minimax-cookie',
        mode,
        endpoint,
        cookie,
        groupId,
        maxBytes: DESKTOP_RATE_LIMIT_HTTP_MAX_BYTES
      }
      const result = DesktopHttpFetchResultSchema.parse(
        await call(DESKTOP_RATE_LIMIT_HTTP_FETCH_METHOD, params, combineSignal(signal, lifetime))
      )
      return responseFromDesktopHttpResult(result)
    },
    clearMiniMaxSessionCookieJar: async () => {
      const params: DesktopRateLimitHttpParams = { kind: 'minimax-clear' }
      await call(DESKTOP_RATE_LIMIT_HTTP_FETCH_METHOD, params, lifetime)
    },
    fetchOpenCodeWithCookies: async (url, init, authCookies, proxy) => {
      const validatedCookies = authCookies.filter(
        (
          cookie
        ): cookie is { name: 'auth' | '__Host-auth' | '__Host-console_session'; value: string } =>
          cookie.name === 'auth' ||
          cookie.name === '__Host-auth' ||
          cookie.name === '__Host-console_session'
      )
      const params: DesktopRateLimitHttpParams = {
        kind: 'opencode-cookie',
        url,
        headers: [...new Headers(init?.headers).entries()],
        redirect: init?.redirect ?? 'follow',
        maxBytes: DESKTOP_RATE_LIMIT_HTTP_MAX_BYTES,
        authCookies: validatedCookies,
        ...(proxy ? { proxy: normalizeOptionalProxy(proxy) } : {})
      }
      const result = DesktopHttpFetchResultSchema.parse(
        await call(
          DESKTOP_RATE_LIMIT_HTTP_FETCH_METHOD,
          params,
          combineSignal(init?.signal, lifetime)
        )
      )
      return responseFromDesktopHttpResult(result)
    },
    fetchCursorDashboard: async (url, token, options) => {
      const params: DesktopRateLimitHttpParams = {
        kind: 'cursor-cookie',
        url,
        method: options.method ?? 'GET',
        subject: token.subject,
        rawToken: token.raw,
        ...(options.networkProxySettings
          ? { proxy: normalizeOptionalProxy(options.networkProxySettings) }
          : {})
      }
      const result = DesktopHttpFetchResultSchema.parse(
        await call(
          DESKTOP_RATE_LIMIT_HTTP_FETCH_METHOD,
          params,
          combineSignal(options.signal, lifetime)
        )
      )
      return {
        status: result.status,
        retryAfter: new Headers(result.headers).get('retry-after'),
        bodyText: result.body
      }
    }
  }
}
