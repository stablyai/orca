import {
  DESKTOP_HTTP_DEFAULT_MAX_BYTES,
  DesktopHttpFetchResultSchema,
  DESKTOP_USAGE_HTTP_FETCH_METHOD,
  DESKTOP_USAGE_READING_METHOD,
  type DesktopHttpFetchParams,
  type DesktopUsageReading
} from '../../shared/backend/desktop-http-contract'
import type { NetworkProxySettings } from '#shared/network/network-proxy'
import type { MainHttpFetchInit } from '../network/http-client'
import type { RateLimitHttpClient } from '../rate-limits/rate-limit-http-client'

type ControlCall = (method: string, params: unknown, signal?: AbortSignal) => Promise<unknown>

const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304])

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
    const signal = init.signal ? AbortSignal.any([init.signal, lifetime]) : lifetime
    const result = DesktopHttpFetchResultSchema.parse(await call(method, params, signal))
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
}

/** Usage requests only: single calls and whole cookie readings go out through main. */
export function createDesktopRateLimitHttpClient(
  call: ControlCall,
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
