import { isIP } from 'node:net'
import { hasUnnameableCookiePartition, type CdpCookie } from './browser-cdp-cookie'
import { normalizeCookieDomain } from './policy/cookie-domain-normalization'
import {
  normalizeCookiePartitionSite,
  type SourcePartitionRead
} from './sources/browser-cookie-source-partition'
import type { CookieClearIdentity } from './storage/cookie-store-contracts'

export const HOST_COOKIE_PREFIX = '__Host-'

/** A non-expired source cookie that wasn't written (e.g. failed decrypt or invalid URL/pair) but still owns its live slot. */
export type ProtectedCookieSlot = {
  name: string
  domain: string
  path: string
  partition: SourcePartitionRead
}

/** The slot Chromium keeps one cookie in: a second write to it replaces the first. */
export type CookieCoordinate = {
  name: string
  domain: string
  path: string
  hostOnly: boolean
  partition: string
}

export type CoordinateKeyCaches = {
  domains: Map<string, string | null>
  partitionSites: Map<string, string | null>
}

export function newCoordinateKeyCaches(): CoordinateKeyCaches {
  return { domains: new Map(), partitionSites: new Map() }
}

export function identityCoordinate(
  identity: Pick<CookieClearIdentity, 'name' | 'domain' | 'path' | 'hostOnly' | 'partitionKey'>,
  caches: CoordinateKeyCaches
): CookieCoordinate | null {
  const { domain } = identity
  if (!domain) {
    return null
  }
  let normalized = caches.domains.get(domain)
  if (normalized === undefined) {
    normalized = normalizeCookieDomain(domain)
    caches.domains.set(domain, normalized)
  }
  if (!normalized) {
    return null
  }
  return {
    name: identity.name,
    domain: normalized,
    path: identity.path || '/',
    hostOnly: identity.hostOnly === true,
    partition: identity.partitionKey
      ? `${identity.partitionKey.topLevelSite}|${identity.partitionKey.hasCrossSiteAncestor ? '1' : '0'}`
      : ''
  }
}

export function cdpCookieCoordinate(
  cookie: CdpCookie,
  caches: CoordinateKeyCaches
): CookieCoordinate | null {
  if (hasUnnameableCookiePartition(cookie)) {
    return null
  }
  let partitionKey: CookieClearIdentity['partitionKey']
  if (cookie.partitionKey) {
    const rawSite = cookie.partitionKey.topLevelSite ?? ''
    let topLevelSite = caches.partitionSites.get(rawSite)
    if (topLevelSite === undefined) {
      topLevelSite = normalizeCookiePartitionSite(rawSite)
      caches.partitionSites.set(rawSite, topLevelSite)
    }
    if (!topLevelSite || typeof cookie.partitionKey.hasCrossSiteAncestor !== 'boolean') {
      return null
    }
    partitionKey = { topLevelSite, hasCrossSiteAncestor: cookie.partitionKey.hasCrossSiteAncestor }
  }
  return identityCoordinate(
    {
      name: cookie.name,
      domain: cookie.domain,
      path: cookie.path,
      hostOnly: !cookie.domain?.startsWith('.'),
      partitionKey
    },
    caches
  )
}

export function coordinateKey(coordinate: CookieCoordinate | null): string | null {
  if (!coordinate) {
    return null
  }
  const { name, domain, path, hostOnly, partition } = coordinate
  return `${name}\0${domain}\0${path}\0${hostOnly ? '1' : '0'}\0${partition}`
}

export function cookieValuesByKey(
  cookies: readonly CdpCookie[],
  caches: CoordinateKeyCaches,
  name?: string
): Map<string, string> {
  const values = new Map<string, string>()
  for (const cookie of cookies) {
    if (name !== undefined && cookie.name !== name) {
      continue
    }
    const key = coordinateKey(cdpCookieCoordinate(cookie, caches))
    if (key) {
      values.set(key, cookie.value)
    }
  }
  return values
}

// Chromium canonicalizes a cookie path as a URL path, including encoded dot segments.
export function importDestinationKey(slot: CookieCoordinate | null): string | null {
  if (!slot) {
    return null
  }
  const hostOnly = slot.hostOnly || !slot.domain.includes('.') || isIP(slot.domain) !== 0
  let path = '/'
  if (slot.path !== '/' && slot.path.startsWith('/')) {
    const url = new URL('https://example.com/')
    // The pathname setter strips tabs and leaves pipes literal, unlike Chromium's cookie store.
    url.pathname = slot.path.replace(/[\t\r\n|]/g, encodeURIComponent)
    path = url.pathname
  }
  return coordinateKey({ ...slot, hostOnly, path })
}

export function protectedSlotCoordinateKey(
  slot: ProtectedCookieSlot,
  caches: CoordinateKeyCaches
): string | null {
  if (slot.partition.status === 'unreadable') {
    return null
  }
  const isHostPrefixed = slot.name.startsWith(HOST_COOKIE_PREFIX)
  return importDestinationKey(
    identityCoordinate(
      {
        name: slot.name,
        domain: slot.domain,
        path: isHostPrefixed ? '/' : slot.path,
        hostOnly: isHostPrefixed || !slot.domain.startsWith('.'),
        partitionKey:
          slot.partition.status === 'partitioned' ? slot.partition.partitionKey : undefined
      },
      caches
    )
  )
}

/** Keeps the last row per slot key in order, stashing earlier colliding rows as fallbacks. */
export function partitionSlotWrites<T extends { key: string | null }>(
  items: readonly T[]
): { primary: T[]; fallbacksByKey: Map<string, T[]> } {
  const lastIndexByKey = new Map<string, number>()
  items.forEach((item, index) => {
    if (item.key) {
      lastIndexByKey.set(item.key, index)
    }
  })
  const primary: T[] = []
  const fallbacksByKey = new Map<string, T[]>()
  items.forEach((item, index) => {
    if (!item.key || lastIndexByKey.get(item.key) === index) {
      primary.push(item)
      return
    }
    let fallbacks = fallbacksByKey.get(item.key)
    if (!fallbacks) {
      fallbacks = []
      fallbacksByKey.set(item.key, fallbacks)
    }
    fallbacks.push(item)
  })
  return { primary, fallbacksByKey }
}
