import type { CdpCookie } from './browser-cdp-cookie'
import { CookieSessionFatalError } from './browser-cookie-debugger-session'
import {
  cdpCookieCoordinate,
  coordinateKey,
  newCoordinateKeyCaches,
  protectedSlotCoordinateKey,
  type CoordinateKeyCaches,
  type CookieCoordinate,
  type ProtectedCookieSlot
} from './browser-cookie-coordinate'
import type { CdpCookieSlot, CookieImportWriteStore } from './storage/cookie-store-contracts'
import { errorMessage } from '#shared/errors/error-message'

type ShadowRemovalStore = Required<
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

const anyPathMatches = (livePath: string, list: readonly CookieCoordinate[] | undefined): boolean =>
  list !== undefined && list.some((imported) => pathMatches(livePath, imported.path))

// True when an imported cookie shares a host with `live` and its path matches too.
// Chromium sends longer paths first, so only an equal or deeper live path can shadow the import.
function shadowsAnyLanded(live: CookieCoordinate, index: GroupLandedIndex): boolean {
  if (anyPathMatches(live.path, index.byExactDomain.get(live.domain))) {
    return true
  }
  for (let dot = live.domain.indexOf('.'); dot !== -1; dot = live.domain.indexOf('.', dot + 1)) {
    if (anyPathMatches(live.path, index.domainCookiesByDomain.get(live.domain.slice(dot + 1)))) {
      return true
    }
  }
  return !live.hostOnly && anyPathMatches(live.path, index.byParentSuffix.get(live.domain))
}

const isFatalDeleteError = (err: unknown): boolean =>
  err instanceof CookieSessionFatalError ||
  /debugger is not attached|target closed|webcontents.*destroyed/i.test(errorMessage(err))

export type ConfirmedImportWrite = { coordinate: CookieCoordinate; key: string; value: string }

const MAX_LOGGED_FAILURES = 5

type RemovalCandidate = { cookie: CdpCookie; coordinate: CookieCoordinate }

/** The jar's value at each slot, and the cookies in it that this import did not write. */
function readLiveJar(
  rawLive: readonly CdpCookie[],
  importedKeys: ReadonlySet<string>,
  caches: CoordinateKeyCaches
): { liveValueByKey: Map<string, string>; candidates: RemovalCandidate[] } {
  const liveValueByKey = new Map<string, string>()
  const candidates: RemovalCandidate[] = []
  for (const cookie of rawLive) {
    const coordinate = cdpCookieCoordinate(cookie, caches)
    const key = coordinateKey(coordinate)
    if (!coordinate || !key) {
      continue
    }
    liveValueByKey.set(key, cookie.value)
    if (!importedKeys.has(key) && cookie.domain && cookie.path) {
      candidates.push({ cookie, coordinate })
    }
  }
  return { liveValueByKey, candidates }
}

const landedGroup = (coordinate: CookieCoordinate): string =>
  `${coordinate.name}\0${coordinate.partition}`

type LandedWrites = {
  byGroup: Map<string, GroupLandedIndex>
  // Chromium may store a write at another slot (a dotted IP or single-label host becomes host-only,
  // a path gets percent-encoded); a live cookie holding such a write's value is that write.
  relocatedValues: Set<string>
}

/** Splits the writes into those the jar holds at their own slot and those it does not. */
function indexLandedWrites(
  written: readonly ConfirmedImportWrite[],
  liveValueByKey: ReadonlyMap<string, string>
): LandedWrites {
  const byGroup = new Map<string, GroupLandedIndex>()
  const relocatedValues = new Set<string>()
  for (const { coordinate, key, value } of written) {
    const group = landedGroup(coordinate)
    if (liveValueByKey.get(key) !== value) {
      relocatedValues.add(`${group}\0${value}`)
      continue
    }
    let index = byGroup.get(group)
    if (!index) {
      index = {
        byExactDomain: new Map(),
        domainCookiesByDomain: new Map(),
        byParentSuffix: new Map()
      }
      byGroup.set(group, index)
    }
    addLandedToIndex(index, coordinate)
  }
  return { byGroup, relocatedValues }
}

function findShadowingSlots(
  candidates: readonly RemovalCandidate[],
  { byGroup, relocatedValues }: LandedWrites
): CdpCookieSlot[] {
  const shadowing: CdpCookieSlot[] = []
  const hasRelocated = relocatedValues.size > 0
  for (const { cookie, coordinate } of candidates) {
    const group = landedGroup(coordinate)
    if (hasRelocated && relocatedValues.has(`${group}\0${cookie.value}`)) {
      continue
    }
    const index = byGroup.get(group)
    if (index && shadowsAnyLanded(coordinate, index)) {
      // CDP deletes by exact domain spelling, so a host-only cookie never matches a domain one.
      shadowing.push({
        name: cookie.name,
        domain: cookie.domain!,
        path: cookie.path!,
        ...(cookie.partitionKey ? { partitionKey: cookie.partitionKey } : {})
      })
    }
  }
  return shadowing
}

/**
 * Deletes older same-name cookies that would be sent before an imported one. Chromium sends the
 * longer path, then the older cookie first, and most servers read only the first, so a leftover
 * sibling at another host, domain or path would shadow the import. Runs after the writes, and only
 * imported cookies the jar holds at their own slot justify a deletion, so a rejected or relocated
 * write never costs the user their old login or the cookie it just wrote.
 */
async function removeCookiesShadowingImport(
  store: ShadowRemovalStore,
  written: readonly ConfirmedImportWrite[],
  importedKeys: ReadonlySet<string>,
  log: (message: string) => void,
  options?: {
    caches?: CoordinateKeyCaches
    liveCookies?: readonly CdpCookie[]
  }
): Promise<number> {
  if (written.length === 0) {
    return 0
  }
  const caches = options?.caches ?? newCoordinateKeyCaches()
  const rawLive = options?.liveCookies ?? (await store.readAllCdpCookies())
  const { liveValueByKey, candidates } = readLiveJar(rawLive, importedKeys, caches)
  // Common fresh-profile fast path: every live cookie is already owned by this import.
  if (candidates.length === 0) {
    return 0
  }
  const shadowing = findShadowingSlots(candidates, indexLandedWrites(written, liveValueByKey))

  let removed = 0
  let failed = 0
  for (const slot of shadowing) {
    try {
      await store.deleteCdpCookie(slot)
      removed += 1
    } catch (err) {
      // The import already landed; a cookie left behind only keeps the previous merge behaviour.
      failed += 1
      if (failed <= MAX_LOGGED_FAILURES) {
        log(`  stale cookie removal failed: name=${slot.name} err=${String(err)}`)
      }
      if (isFatalDeleteError(err)) {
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
  liveCookies?: readonly CdpCookie[]
): Promise<void> {
  if (!store.readAllCdpCookies || !store.deleteCdpCookie || written.length === 0) {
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
      { caches, liveCookies }
    )
    if (removed > 0) {
      log(`  removed ${removed} older same-name cookies that would shadow the import`)
    }
  } catch (err) {
    log(`  stale cookie removal skipped: ${String(err)}`)
  }
}
