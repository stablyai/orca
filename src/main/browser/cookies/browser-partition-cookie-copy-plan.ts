import {
  emptyWslMoveBrowserCookieCopyCounts,
  type WslMoveBrowserCookieCopyCounts
} from '../../../shared/wsl-move/wsl-move-browser-cookie-copy'
import { isValidCdpCookie, type CdpCookie } from './browser-cdp-cookie'
import { cdpCookieScopeKey, identityFromCdpCookie } from './browser-cookie-clear-store'
import type { CookieClearIdentity } from './storage/cookie-store-contracts'
import {
  isGoogleCookieDomain,
  isGoogleSourceBoundCookie,
  isNonTransplantableCookieDomain
} from './policy/cookie-import-exclusions'
import { normalizeCookieDomain } from './policy/cookie-domain-normalization'
import { readJsonCookiePartition } from './sources/browser-cookie-source-partition'

export type BrowserPartitionCookieCopyPlan = {
  writes: CookieClearIdentity[]
  /** Skip and reject counts; the copy adds the write results. */
  counts: WslMoveBrowserCookieCopyCounts
}

/** Pure: what to write from `source` into a jar that already holds `destination`. */
export function planBrowserPartitionCookieCopy(
  source: readonly CdpCookie[],
  destination: readonly CdpCookie[],
  // A jar taking back its own saved cookies is not a transplant.
  options: { sameJar?: boolean; excludeGoogle?: boolean } = {}
): BrowserPartitionCookieCopyPlan {
  const counts = emptyWslMoveBrowserCookieCopyCounts()
  const present = new Set<string>()
  for (const cookie of destination) {
    if (!isValidCdpCookie(cookie)) {
      throw new Error('browser_partition_cookie_destination_invalid')
    }
    const key = cookieKey(cookie)
    if (key) {
      present.add(key)
    }
  }
  const writes: CookieClearIdentity[] = []
  for (const cookie of source) {
    const host = typeof cookie.domain === 'string' ? normalizeCookieDomain(cookie.domain) : null
    if (typeof cookie.name !== 'string' || !host || typeof cookie.value !== 'string') {
      counts.rejected += 1
      continue
    }
    if (
      !options.sameJar &&
      ((options.excludeGoogle && isGoogleCookieDomain(host)) ||
        isGoogleSourceBoundCookie(cookie.name, host) ||
        isNonTransplantableCookieDomain(host))
    ) {
      counts.skippedSourceBound += 1
      continue
    }
    if (cookie.partitionKeyOpaque === true) {
      counts.skippedOpaquePartition += 1
      continue
    }
    const key = cookieKey(cookie)
    if (!key) {
      counts.rejected += 1
      continue
    }
    if (present.has(key)) {
      counts.skippedPresent += 1
      continue
    }
    let identity: CookieClearIdentity
    try {
      identity = identityFromCdpCookie(cookieUrl(cookie, host), cookie)
    } catch {
      counts.rejected += 1
      continue
    }
    present.add(key)
    writes.push(identity)
  }
  return { writes, counts }
}

function cookieKey(cookie: CdpCookie): string | null {
  const scope = cdpCookieScopeKey(cookie)
  if (!scope) {
    return null
  }
  if (cookie.partitionKeyOpaque === true) {
    return null
  }
  const partition = readJsonCookiePartition(cookie.partitionKey, cookie.partitionKeyOpaque)
  if (partition.status === 'unreadable') {
    return null
  }
  const partitionKey =
    partition.status === 'partitioned'
      ? [partition.partitionKey.topLevelSite, partition.partitionKey.hasCrossSiteAncestor]
      : null
  return JSON.stringify([scope, partitionKey])
}

function cookieUrl(cookie: CdpCookie, host: string): string {
  const url = new URL(`${cookie.secure ? 'https' : 'http'}://${host}/`)
  url.pathname = cookie.path?.startsWith('/') ? cookie.path : '/'
  return url.toString()
}
