import { fingerprintIdentity, fingerprintSlot } from './refresh/cookie-import-fingerprints'
import type { CdpCookie } from './browser-cdp-cookie'
import { isFatalCookieStoreError } from './browser-cookie-debugger-session'
import {
  cdpCookieCoordinate,
  coordinateKey,
  cookieValuesByKey,
  protectedSlotCoordinateKey,
  type CoordinateKeyCaches,
  type CookieCoordinate,
  type ProtectedCookieSlot
} from './browser-cookie-coordinate'
import type { CdpCookieSlot, CookieImportWriteStore } from './storage/cookie-store-contracts'

export type ShadowRemovalStore = Required<
  Pick<CookieImportWriteStore, 'readAllCdpCookies' | 'deleteCdpCookie'>
>

// RFC 6265 path-match.
function pathMatches(requestPath: string, cookiePath: string): boolean {
  return (
    requestPath === cookiePath ||
    (requestPath.startsWith(cookiePath) &&
      (cookiePath.endsWith('/') || requestPath[cookiePath.length] === '/'))
  )
}

function pushGrouped(
  map: Map<string, CookieCoordinate[]>,
  key: string,
  item: CookieCoordinate
): void {
  const list = map.get(key)
  if (list) {
    list.push(item)
  } else {
    map.set(key, [item])
  }
}

// Per-(name, partition) domain suffix index so overlap checks stay O(labelDepth) across shared names like `_ga`.
type GroupLandedIndex = {
  byExactDomain: Map<string, CookieCoordinate[]>
  domainCookiesByDomain: Map<string, CookieCoordinate[]>
  byParentSuffix: Map<string, CookieCoordinate[]>
}

function addLandedToIndex(index: GroupLandedIndex, imported: CookieCoordinate): void {
  pushGrouped(index.byExactDomain, imported.domain, imported)
  if (!imported.hostOnly) {
    pushGrouped(index.domainCookiesByDomain, imported.domain, imported)
  }
  for (
    let dot = imported.domain.indexOf('.');
    dot !== -1;
    dot = imported.domain.indexOf('.', dot + 1)
  ) {
    pushGrouped(index.byParentSuffix, imported.domain.slice(dot + 1), imported)
  }
}

// Chromium sends longer paths first, so only an equal or deeper live path can shadow the import.
function shadowsAnyLanded(
  live: CookieCoordinate,
  index: GroupLandedIndex,
  stillLanded?: (imported: CookieCoordinate) => boolean
): boolean {
  const matches = (list: readonly CookieCoordinate[] | undefined): boolean =>
    list?.some(
      (imported) => pathMatches(live.path, imported.path) && (!stillLanded || stillLanded(imported))
    ) ?? false
  if (matches(index.byExactDomain.get(live.domain))) {
    return true
  }
  for (let dot = live.domain.indexOf('.'); dot !== -1; dot = live.domain.indexOf('.', dot + 1)) {
    if (matches(index.domainCookiesByDomain.get(live.domain.slice(dot + 1)))) {
      return true
    }
  }
  return !live.hostOnly && matches(index.byParentSuffix.get(live.domain))
}

export type ConfirmedImportWrite = { coordinate: CookieCoordinate; key: string; value: string }

const MAX_LOGGED_FAILURES = 5

type ShadowRemovalOptions = {
  liveCookies?: readonly CdpCookie[]
  shouldContinue?: () => boolean
  before: ReadonlyMap<string, string>
  removed?: Set<string>
}

/**
 * Deletes older same-name cookies that would be sent before an imported one. Chromium sends the
 * longer path, then the older cookie first, and most servers read only the first, so a leftover
 * sibling at another host, domain or path would shadow the import. Runs after the writes, and only
 * imported cookies the jar holds at their own slot justify a deletion, so a rejected or relocated
 * write never costs the user their old login or the cookie it just wrote.
 */
export async function removeCookiesShadowingImport(
  store: ShadowRemovalStore,
  written: readonly ConfirmedImportWrite[],
  importedKeys: ReadonlySet<string>,
  log: (message: string) => void,
  options: ShadowRemovalOptions & { caches: CoordinateKeyCaches }
): Promise<number> {
  if (written.length === 0 || (options.shouldContinue && !options.shouldContinue())) {
    return 0
  }
  const caches = options.caches
  const rawLive = options.liveCookies ?? (await store.readAllCdpCookies())
  if (options.shouldContinue && !options.shouldContinue()) {
    return 0
  }
  const liveValueByKey = new Map<string, string>()
  const candidates: { cookie: CdpCookie; coordinate: CookieCoordinate }[] = []
  for (const cookie of rawLive) {
    const coordinate = cdpCookieCoordinate(cookie, caches)
    const key = coordinateKey(coordinate)
    if (!coordinate || !key) {
      continue
    }
    liveValueByKey.set(key, cookie.value)
    if (
      !importedKeys.has(key) &&
      cookie.domain &&
      cookie.path &&
      options.before.get(key) === cookie.value
    ) {
      candidates.push({ cookie, coordinate })
    }
  }
  // Common fresh-profile fast path: every live cookie is already owned by this import.
  if (candidates.length === 0) {
    return 0
  }

  const group = (coordinate: CookieCoordinate): string =>
    `${coordinate.name}\0${coordinate.partition}`
  const landedByGroup = new Map<string, GroupLandedIndex>()
  // Chromium may store a write at another slot (a dotted IP or single-label host becomes host-only,
  // a path gets percent-encoded); a live cookie holding such a write's value is that write.
  const relocatedValues = new Set<string>()
  for (const { coordinate, key, value } of written) {
    const g = group(coordinate)
    if (liveValueByKey.get(key) === value) {
      let index = landedByGroup.get(g)
      if (!index) {
        index = {
          byExactDomain: new Map(),
          domainCookiesByDomain: new Map(),
          byParentSuffix: new Map()
        }
        landedByGroup.set(g, index)
      }
      addLandedToIndex(index, coordinate)
    } else {
      relocatedValues.add(`${g}\0${value}`)
    }
  }

  let removed = 0
  let failed = 0
  const hasRelocated = relocatedValues.size > 0
  for (const { cookie, coordinate } of candidates) {
    const g = group(coordinate)
    if (hasRelocated && relocatedValues.has(`${g}\0${cookie.value}`)) {
      continue
    }
    const index = landedByGroup.get(g)
    if (!index || !shadowsAnyLanded(coordinate, index)) {
      continue
    }
    if (options.shouldContinue && !options.shouldContinue()) {
      break
    }
    // CDP deletes by exact domain spelling, so a host-only cookie never matches a domain one.
    const slot: CdpCookieSlot = {
      name: cookie.name,
      domain: cookie.domain!,
      path: cookie.path!,
      ...(cookie.partitionKey ? { partitionKey: cookie.partitionKey } : {})
    }
    try {
      const current = cookieValuesByKey(await store.readAllCdpCookies(), caches, slot.name)
      if (options.shouldContinue && !options.shouldContinue()) {
        break
      }
      const unchanged = (row: CookieCoordinate): boolean => {
        const key = coordinateKey(row)
        return key !== null && current.get(key) === liveValueByKey.get(key)
      }
      if (!unchanged(coordinate) || !shadowsAnyLanded(coordinate, index, unchanged)) {
        continue
      }
      await store.deleteCdpCookie(slot)
      options.removed?.add(fingerprintIdentity(fingerprintSlot(slot)))
      removed += 1
    } catch (err) {
      // The import already landed; a cookie left behind only keeps the previous merge behaviour.
      failed += 1
      if (failed <= MAX_LOGGED_FAILURES) {
        log(`  stale cookie removal failed: name=${slot.name} err=${String(err)}`)
      }
      if (isFatalCookieStoreError(err)) {
        break
      }
    }
  }
  return removed
}

/** Best-effort post-write cleanup: a read or delete error never fails the already-landed import. */
export async function tidyCookiesShadowingImport(
  store: Pick<CookieImportWriteStore, 'readAllCdpCookies' | 'deleteCdpCookie'>,
  written: readonly ConfirmedImportWrite[],
  writtenKeys: readonly (string | null)[],
  protectedSlots: readonly ProtectedCookieSlot[] | undefined,
  caches: CoordinateKeyCaches,
  log: (message: string) => void,
  options: ShadowRemovalOptions
): Promise<void> {
  if (
    !store.readAllCdpCookies ||
    !store.deleteCdpCookie ||
    written.length === 0 ||
    (options.shouldContinue && !options.shouldContinue())
  ) {
    return
  }
  const protectedKeys = new Set(writtenKeys.filter((key): key is string => key !== null))
  for (const slot of protectedSlots ?? []) {
    const key = protectedSlotCoordinateKey(slot, caches)
    if (key) {
      protectedKeys.add(key)
    }
  }
  try {
    const removed = await removeCookiesShadowingImport(
      {
        readAllCdpCookies: store.readAllCdpCookies.bind(store),
        deleteCdpCookie: store.deleteCdpCookie.bind(store)
      },
      written,
      protectedKeys,
      log,
      { caches, ...options }
    )
    if (removed > 0) {
      log(`  removed ${removed} older same-name cookies that would shadow the import`)
    }
  } catch (err) {
    log(`  stale cookie removal skipped: ${String(err)}`)
  }
}
