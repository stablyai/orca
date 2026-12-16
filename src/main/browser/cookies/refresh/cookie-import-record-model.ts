import { fingerprintIdentity, type CookieFingerprint } from './cookie-import-fingerprints'

export type { CookieFingerprint } from './cookie-import-fingerprints'

export type CookieImportSiteRecord = { importedAt: number; cookies: CookieFingerprint[] }

export type CookieImportSourceRecord = {
  browserFamily: string
  /** The source profile's folder, stable across renames of its display name. */
  profileDirectory: string
  profileName: string
}

/** What a jar was last imported from, which sites, and the jar's copy of each site at that time. */
export type CookieImportRecord = {
  source: CookieImportSourceRecord
  /** When an import with no site list last ran from this source; it counts for every site. */
  fullImportAt: number | null
  /** When Refresh last ran for this source, even if every site was already up to date. */
  lastRefreshedAt?: number
  sites: Record<string, CookieImportSiteRecord>
}

export function recordedRefreshSites(
  record: CookieImportRecord,
  changedSites?: readonly string[]
): string[] {
  return changedSites
    ? [...new Set(changedSites)].filter((site) => Object.hasOwn(record.sites, site))
    : Object.keys(record.sites)
}

function sameSource(a: CookieImportSourceRecord, b: CookieImportSourceRecord): boolean {
  return a.browserFamily === b.browserFamily && a.profileDirectory === b.profileDirectory
}

/** Another source replaces the record; a scoped import or refresh touches only its own sites. */
export function mergeCookieImportRecord(
  previous: CookieImportRecord | null,
  next: {
    source: CookieImportSourceRecord
    full: boolean
    at: number
    refreshed?: boolean
    sites: Record<string, CookieImportSiteRecord>
  }
): CookieImportRecord {
  const keep = previous && sameSource(previous.source, next.source) ? previous : null
  const lastRefreshedAt = next.refreshed ? next.at : keep?.lastRefreshedAt
  return {
    source: next.source,
    // A full import from a new source still replaces the old record's sites wholesale.
    fullImportAt: next.full ? next.at : (keep?.fullImportAt ?? null),
    ...(lastRefreshedAt === undefined ? {} : { lastRefreshedAt }),
    sites: next.full ? { ...next.sites } : { ...keep?.sites, ...next.sites }
  }
}

// A page can sign out or rotate a login between the write and the final jar read.
export function applyConfirmedCookieChanges(
  previous: readonly CookieFingerprint[],
  written: readonly CookieFingerprint[],
  removed: ReadonlySet<string>,
  current: readonly CookieFingerprint[],
  nowSeconds: number
): { cookies: CookieFingerprint[]; landed: CookieFingerprint[]; removedShadow: boolean } {
  const live = new Map(current.map((cookie) => [fingerprintIdentity(cookie), cookie]))
  const expected = new Map<string, CookieFingerprint>()
  const landed: CookieFingerprint[] = []
  let removedShadow = false
  for (const cookie of previous) {
    const key = fingerprintIdentity(cookie)
    if (!live.has(key)) {
      if (removed.has(key)) {
        removedShadow = true
        continue
      }
      if (cookie.e !== undefined && cookie.e <= nowSeconds) {
        continue
      }
    }
    expected.set(key, cookie)
  }
  for (const cookie of written) {
    const key = fingerprintIdentity(cookie)
    const observed = live.get(key)
    // Accept Chromium's capped expiry only for the exact value we submitted.
    if (observed?.h === cookie.h) {
      expected.set(key, observed)
      landed.push(observed)
    } else {
      expected.set(key, cookie)
    }
  }
  return { cookies: [...expected.values()], landed, removedShadow }
}

/**
 * Whether Orca's copy of a site moved since it was imported: an imported cookie now has another
 * value or is gone before its expiry, or a new HttpOnly cookie appeared (e.g. a sign-in in Orca).
 * Non-HttpOnly cookies added later (analytics, preferences) don't count.
 */
export function siteChangedSinceImport(
  imported: readonly CookieFingerprint[],
  current: readonly CookieFingerprint[],
  nowSeconds: number
): boolean {
  // Legacy and opaque coordinates cannot prove which partition survived.
  if (
    imported.some((cookie) => cookie.k === undefined) ||
    current.some((cookie) => cookie.k === undefined)
  ) {
    return true
  }
  const importedIds = new Set(imported.map(fingerprintIdentity))
  const currentHashes = new Map<string, Set<string>>()
  for (const cookie of current) {
    const key = fingerprintIdentity(cookie)
    if (cookie.ho === 1 && !importedIds.has(key)) {
      return true
    }
    const hashes = currentHashes.get(key) ?? new Set<string>()
    hashes.add(cookie.h)
    currentHashes.set(key, hashes)
  }
  return imported.some((cookie) => {
    const hashes = currentHashes.get(fingerprintIdentity(cookie))
    if (hashes) {
      // A live replacement with a new value is a change in Orca, even past the old expiry.
      return !hashes.has(cookie.h)
    }
    // Expiring on its own isn't a change in Orca.
    return cookie.e === undefined || cookie.e > nowSeconds
  })
}

/** Whether a refresh wrote anything new for a site (or renewed expiry when `includeExpiry` is set). */
export function siteValuesDiffer(
  before: readonly CookieFingerprint[],
  after: readonly CookieFingerprint[],
  includeExpiry = false
): boolean {
  const key = (c: CookieFingerprint) =>
    includeExpiry
      ? `${fingerprintIdentity(c)}\0${c.h}\0${c.e ?? ''}`
      : `${fingerprintIdentity(c)}\0${c.h}`
  const seen = new Set(before.map(key))
  return after.some((c) => !seen.has(key(c)))
}
