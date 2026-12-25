import { registrableFamily } from '../policy/cookie-domain'
import {
  normalizeCookiePartitionSite,
  type SourcePartitionRead
} from './browser-cookie-source-partition'

// Containers, private windows and first-party isolation hold logins the user's own context never sees.
export type FirefoxCookieContext = { kind: 'default'; partitionKey: string } | { kind: 'isolated' }

const DEFAULT_CONTEXT: FirefoxCookieContext = { kind: 'default', partitionKey: '' }
const ISOLATED_CONTEXT: FirefoxCookieContext = { kind: 'isolated' }

function isUnsetAttribute(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === '' ||
    value === 0 ||
    value === '0' ||
    value === false
  )
}

/** Reads moz_cookies.originAttributes, e.g. `^userContextId=2&partitionKey=%28https%2Cexample.com%29`. */
export function readFirefoxOriginSuffix(suffix: unknown): FirefoxCookieContext {
  if (suffix === undefined || suffix === null || suffix === '') {
    return DEFAULT_CONTEXT
  }
  if (typeof suffix !== 'string' || !suffix.startsWith('^')) {
    return ISOLATED_CONTEXT
  }
  // Firefox percent-encodes every value, so a literal '+' never appears and URLSearchParams decoding is exact.
  return readFirefoxOriginAttributes(Object.fromEntries(new URLSearchParams(suffix.slice(1))))
}

/** Reads the object form the session store writes for each session cookie. */
export function readFirefoxOriginAttributes(attributes: unknown): FirefoxCookieContext {
  if (attributes === undefined || attributes === null) {
    return DEFAULT_CONTEXT
  }
  if (typeof attributes !== 'object' || Array.isArray(attributes)) {
    return ISOLATED_CONTEXT
  }
  let partitionKey: unknown
  for (const [name, value] of Object.entries(attributes)) {
    if (name === 'partitionKey') {
      partitionKey = value
    } else if (!isUnsetAttribute(value)) {
      return ISOLATED_CONTEXT
    }
  }
  if (isUnsetAttribute(partitionKey)) {
    return DEFAULT_CONTEXT
  }
  return typeof partitionKey === 'string' ? { kind: 'default', partitionKey } : ISOLATED_CONTEXT
}

/** Maps a Firefox partition key `(scheme,baseDomain[,port][,f])` to Chromium's CHIPS partition; null when Chromium cannot hold it. */
export function readFirefoxPartition(
  partitionKey: string,
  cookieHost: string,
  hasPartitionedAttribute: boolean | null
): SourcePartitionRead | null {
  if (hasPartitionedAttribute === null) {
    return { status: 'unreadable', reason: 'partitioned-attribute column was not an integer flag' }
  }
  if (!partitionKey) {
    return hasPartitionedAttribute
      ? { status: 'unreadable', reason: 'Firefox partitioned cookie has no partition key' }
      : { status: 'unpartitioned' }
  }
  // Sanitized ':' (IPv6 hosts) is stored as '+'.
  const match = /^\(([^,()]+),([^,()]+)(?:,(\d+))?(,f)?\)$/.exec(partitionKey.replaceAll('+', ':'))
  if (!match) {
    return null
  }
  const [, scheme, baseDomain, port, foreignAncestor] = match
  // Chromium's partition site has no port, so ported partitions (IP hosts) would collide.
  if (port !== undefined) {
    return null
  }
  const topLevelSite = normalizeCookiePartitionSite(`${scheme}://${baseDomain}/`)
  if (!topLevelSite) {
    return null
  }
  // A same-site partition is first-party CHIPS only with the Partitioned attribute; older A-B-A rows lack the 'f' bit.
  const cookieSite = registrableFamily(cookieHost)
  const sameSiteAncestry =
    foreignAncestor === undefined &&
    scheme === 'https' &&
    hasPartitionedAttribute === true &&
    cookieSite !== null &&
    cookieSite === registrableFamily(baseDomain)
  const hasCrossSiteAncestor = !sameSiteAncestry
  return { status: 'partitioned', partitionKey: { topLevelSite, hasCrossSiteAncestor } }
}
