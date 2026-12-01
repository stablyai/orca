import { normalizeCookieDomain } from './policy/cookie-domain-normalization'
import { readJsonCookiePartition } from './sources/browser-cookie-source-partition'

/** A cookie as CDP's Network domain reports it: unlike `cookies.get()`, with its partition key. */
export type CdpCookiePartitionKey = {
  topLevelSite?: string
  hasCrossSiteAncestor?: boolean
}

export type CdpCookie = {
  name: string
  value: string
  domain?: string
  path?: string
  secure?: boolean
  httpOnly?: boolean
  session?: boolean
  expires?: number
  sameSite?: string
  partitionKey?: CdpCookiePartitionKey | null
  partitionKeyOpaque?: boolean
}

/** Reads the `cookies` array from a `Network.getAllCookies` reply. */
export function cdpCookiesFromCommand(value: unknown): CdpCookie[] {
  if (typeof value !== 'object' || value === null || !('cookies' in value)) {
    return []
  }
  const cookies = value.cookies
  return Array.isArray(cookies) ? cookies : []
}

function isOptional(value: unknown, type: 'string' | 'boolean'): boolean {
  return value === undefined || typeof value === type
}

/** The fields a saved or copied cookie depends on: usable scope, valid partition, value and session class. */
export function isValidCdpCookie(value: unknown): value is CdpCookie {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const cookie: Record<string, unknown> = { ...value }
  if (
    typeof cookie.name !== 'string' ||
    typeof cookie.value !== 'string' ||
    typeof cookie.session !== 'boolean' ||
    typeof cookie.domain !== 'string' ||
    normalizeCookieDomain(cookie.domain) === null ||
    !isOptional(cookie.path, 'string') ||
    !isOptional(cookie.secure, 'boolean') ||
    !isOptional(cookie.httpOnly, 'boolean') ||
    !isOptional(cookie.sameSite, 'string') ||
    !isOptional(cookie.partitionKeyOpaque, 'boolean') ||
    (cookie.expires !== undefined &&
      (typeof cookie.expires !== 'number' || !Number.isFinite(cookie.expires)))
  ) {
    return false
  }
  if (cookie.partitionKey === undefined) {
    return true
  }
  return readJsonCookiePartition(cookie.partitionKey, false).status === 'partitioned'
}

/**
 * For a read whose result is persisted or copied: a reply without a `cookies` array, or with any
 * row missing a field the save or copy depends on, must never pass as an empty (or smaller) jar.
 */
export function requireCdpCookies(value: unknown): CdpCookie[] {
  const cookies =
    typeof value === 'object' && value !== null && 'cookies' in value ? value.cookies : null
  if (!Array.isArray(cookies) || !cookies.every(isValidCdpCookie)) {
    throw new Error('cdp_cookies_reply_invalid')
  }
  return cookies
}
