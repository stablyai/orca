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
  priority?: string
  partitionKey?: CdpCookiePartitionKey | null
  partitionKeyOpaque?: boolean
}

/** CDP can't name an opaque partition (`partitionKeyOpaque: true`) or a nonce one (`false`, no key); ordinary cookies omit the flag. */
export function hasUnnameablePartition({
  partitionKey,
  partitionKeyOpaque
}: Pick<CdpCookie, 'partitionKey' | 'partitionKeyOpaque'>): boolean {
  return partitionKeyOpaque === true || (partitionKeyOpaque !== undefined && !partitionKey)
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

function isCdpCookiePartitionKey(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const key: Record<string, unknown> = { ...value }
  return (
    typeof key.topLevelSite === 'string' &&
    key.topLevelSite.length > 0 &&
    typeof key.hasCrossSiteAncestor === 'boolean'
  )
}

/**
 * The shape a saved or copied cookie depends on. Why shape only: Chromium reports cookies this
 * code can't key (a trailing-dot host, a partition under an extension page), and one of those
 * must not fail the whole jar's read. They get no scope or exact identity and are skipped there.
 */
export function isValidCdpCookie(value: unknown): value is CdpCookie {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const cookie: Record<string, unknown> = { ...value }
  return (
    typeof cookie.name === 'string' &&
    typeof cookie.value === 'string' &&
    typeof cookie.session === 'boolean' &&
    typeof cookie.domain === 'string' &&
    cookie.domain.length > 0 &&
    isOptional(cookie.path, 'string') &&
    isOptional(cookie.secure, 'boolean') &&
    isOptional(cookie.httpOnly, 'boolean') &&
    isOptional(cookie.sameSite, 'string') &&
    isOptional(cookie.partitionKeyOpaque, 'boolean') &&
    (cookie.expires === undefined ||
      (typeof cookie.expires === 'number' && Number.isFinite(cookie.expires))) &&
    (cookie.partitionKey === undefined || isCdpCookiePartitionKey(cookie.partitionKey))
  )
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
