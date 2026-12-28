import type { NetworkProxySettings } from '#shared/network/network-proxy'
import { getMainHttpClient, type MainHttpClient } from '../network/http-client'

export type RateLimitMiniMaxCookieRequest = {
  mode: 'session-cookie-jar' | 'manual-cookie-header'
  cookie: string
  endpoint: string
  groupId: string | null
  signal: AbortSignal
}

export type RateLimitCursorDashboardToken = {
  subject: string
  raw: string
}

export type RateLimitCursorDashboardOptions = {
  method?: 'GET' | 'POST'
  signal?: AbortSignal
  networkProxySettings?: NetworkProxySettings
}

export type RateLimitCursorDashboardResponse = {
  status: number
  retryAfter: string | null
  bodyText: string
}

export type RateLimitHttpClient = MainHttpClient & {
  /** True when cookie-based rate-limit providers can use a desktop Chromium partition (directly or via relay). */
  sessionCookieSupported?: boolean
  fetchMiniMaxWithCookie?(args: RateLimitMiniMaxCookieRequest): Promise<Response>
  clearMiniMaxSessionCookieJar?(): Promise<void>
  fetchOpenCodeWithCookies?(
    url: string,
    init: RequestInit | undefined,
    authCookies: readonly { name: string; value: string }[],
    networkProxySettings?: NetworkProxySettings
  ): Promise<Response>
  fetchCursorDashboard?(
    url: string,
    token: RateLimitCursorDashboardToken,
    options: RateLimitCursorDashboardOptions
  ): Promise<RateLimitCursorDashboardResponse>
}

let rateLimitHttpClientOverride: RateLimitHttpClient | null = null

/** Backend mode installs a relayed client for rate limits only, leaving the global HTTP client untouched. */
export function setRateLimitHttpClient(client: RateLimitHttpClient | null): void {
  rateLimitHttpClientOverride = client
}

export function getRateLimitHttpClient(): RateLimitHttpClient {
  return rateLimitHttpClientOverride ?? getMainHttpClient()
}

export function isRateLimitSessionCookieSupported(): boolean {
  const client = getRateLimitHttpClient()
  return client.sessionCookieSupported ?? client.partitionSession !== undefined
}
