import { createHash } from 'node:crypto'
import { cookieImportSite } from '../../../../shared/browser/cookies/cookie-import-sites'
import type { CdpCookie } from '../browser-cdp-cookie'
import type { CookieCoordinate } from '../browser-cookie-coordinate'
import type { CookieClearIdentity } from '../storage/cookie-store-contracts'
import { readJsonCookiePartition } from '../sources/browser-cookie-source-partition'

/** Jar identity, a short hash of the imported value, and its expiry. */
export type CookieFingerprint = {
  n: string
  d: string
  p: string
  k?: [topLevelSite: string, hasCrossSiteAncestor: boolean] | null
  h: string
  e?: number
  ho?: 1
}

type CookieSlot = Pick<CookieFingerprint, 'n' | 'd' | 'p' | 'k'>

export type CookieImportChanges = {
  submitted?: boolean
  written: CookieFingerprint[]
  removed: Set<string>
}

export const fingerprintIdentity = (c: CookieSlot): string => JSON.stringify([c.n, c.d, c.p, c.k])

export function fingerprintSlot(cookie: Omit<CdpCookie, 'value'>): CookieSlot {
  const partition = readJsonCookiePartition(cookie.partitionKey, cookie.partitionKeyOpaque)
  return {
    n: cookie.name,
    d: cookie.domain ?? '',
    p: cookie.path || '/',
    k:
      partition.status === 'partitioned'
        ? [partition.partitionKey.topLevelSite, partition.partitionKey.hasCrossSiteAncestor]
        : partition.status === 'unpartitioned'
          ? null
          : undefined
  }
}

export function cookieFingerprint(cookie: CdpCookie): CookieFingerprint {
  return {
    ...fingerprintSlot(cookie),
    h: createHash('sha256').update(cookie.value).digest('base64url').slice(0, 16),
    ...(cookie.session || cookie.expires === undefined ? {} : { e: cookie.expires }),
    ...(cookie.httpOnly ? { ho: 1 as const } : {})
  }
}

export function writtenFingerprint(
  identity: CookieClearIdentity,
  coordinate: CookieCoordinate
): CookieFingerprint {
  return cookieFingerprint({
    ...identity,
    domain: coordinate.hostOnly ? coordinate.domain : `.${coordinate.domain}`,
    path: coordinate.path,
    expires: identity.expirationDate
  })
}

export function fingerprintsBySite(
  cookies: readonly (CookieFingerprint | CdpCookie)[],
  sites?: ReadonlySet<string>
): Map<string, CookieFingerprint[]> {
  const bySite = new Map<string, CookieFingerprint[]>()
  const siteByDomain = new Map<string, string | null>()
  for (const cookie of cookies) {
    const domain = 'd' in cookie ? cookie.d : (cookie.domain ?? '')
    let site = siteByDomain.get(domain)
    if (site === undefined) {
      site = cookieImportSite(domain)
      siteByDomain.set(domain, site)
    }
    if (site && (!sites || sites.has(site))) {
      const list = bySite.get(site) ?? []
      list.push('d' in cookie ? cookie : cookieFingerprint(cookie))
      bySite.set(site, list)
    }
  }
  return bySite
}
