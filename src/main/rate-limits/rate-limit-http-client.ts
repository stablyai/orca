import type { DesktopUsageReading } from '#shared/backend/desktop-http-contract'
import { getMainHttpClient, type MainHttpClient } from '../network/http-client'

export type RateLimitHttpClient = MainHttpClient & {
  /** Backend mode only: main runs this work with the same functions normal mode uses. */
  readInMain?<T>(reading: DesktopUsageReading, signal?: AbortSignal): Promise<T>
}

let override: RateLimitHttpClient | null = null

/** Backend mode relays usage requests only; the backend's general HTTP client stays as it is. */
export function setRateLimitHttpClient(client: RateLimitHttpClient | null): void {
  override = client
}

export function getRateLimitHttpClient(): RateLimitHttpClient {
  return override ?? getMainHttpClient()
}

/** Usage from a session cookie needs a desktop browser session, here or in main. */
export function isSessionCookieUsageSupported(): boolean {
  const client = getRateLimitHttpClient()
  return client.partitionSession !== undefined || client.readInMain !== undefined
}
