/** Scope bookkeeping for saved session cookies: what changed, and what Electron's cookie list can settle. */
import type { Cookie } from 'electron'
import type { CdpCookie } from '../browser-cdp-cookie'
import { cdpCookieScopeKey, cdpSameSite, cookieScopeKey } from '../browser-cookie-clear-store'
import { readJsonCookiePartition } from '../sources/browser-cookie-source-partition'

/** 'value': only a session cookie was (re)set there, so Electron's list can tell its new value. */
export type ScopeChange = 'value' | 'other'

export function liveCookieScopeKey(cookie: Cookie): string | null {
  return cookieScopeKey(
    cookie.name,
    cookie.domain,
    cookie.path,
    cookie.hostOnly ?? !cookie.domain?.startsWith('.')
  )
}

export function groupByScope<T>(
  cookies: readonly T[],
  scopeKey: (cookie: T) => string | null
): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const cookie of cookies) {
    const key = scopeKey(cookie)
    if (!key) {
      continue
    }
    const group = groups.get(key)
    if (group) {
      group.push(cookie)
    } else {
      groups.set(key, [cookie])
    }
  }
  return groups
}

/** Whether a live cookie keeps the protections the saved one had; the value may differ. */
function sameCookieAttributes(saved: CdpCookie, live: Cookie): boolean {
  return (
    live.secure === saved.secure &&
    live.httpOnly === saved.httpOnly &&
    cdpSameSite(live.sameSite) === saved.sameSite
  )
}

function savedCookieLiveSignature(cookie: CdpCookie): string {
  return JSON.stringify([
    cookie.value,
    cookie.secure ?? null,
    cookie.httpOnly ?? null,
    cookie.sameSite ?? null
  ])
}

function liveCookieSignature(cookie: Cookie): string {
  return JSON.stringify([
    cookie.value,
    cookie.secure ?? null,
    cookie.httpOnly ?? null,
    cdpSameSite(cookie.sameSite) ?? null
  ])
}

function countBySignature<T>(
  cookies: readonly T[],
  signatureOf: (cookie: T) => string
): Map<string, number> {
  const counts = new Map<string, number>()
  for (const cookie of cookies) {
    const signature = signatureOf(cookie)
    counts.set(signature, (counts.get(signature) ?? 0) + 1)
  }
  return counts
}

/**
 * At quit (no CDP available) for a restored scope that only saw session inserts/overwrites: keep
 * only saved rows whose exact value and protections still appear at least as many times live as
 * saved, so every kept value is still live in the scope. Electron's list has no partition keys, so
 * twins that took each other's value in this window can't be told from untouched ones.
 */
function unchangedSavedCookies(
  savedInScope: readonly CdpCookie[],
  liveSession: readonly Cookie[]
): CdpCookie[] {
  if (liveSession.length < savedInScope.length) {
    return []
  }
  const savedCounts = countBySignature(savedInScope, savedCookieLiveSignature)
  const liveCounts = countBySignature(liveSession, liveCookieSignature)
  return savedInScope.filter((cookie) => {
    if (exactCookieIdentity(cookie) === null) {
      return false
    }
    const signature = savedCookieLiveSignature(cookie)
    return (liveCounts.get(signature) ?? 0) >= (savedCounts.get(signature) ?? 0)
  })
}

export function noteScopeChange(
  changes: Map<string, ScopeChange>,
  key: string,
  change: ScopeChange
): void {
  if (changes.get(key) !== 'other') {
    changes.set(key, change)
  }
}

export type SavedCookiesAfterChangesOptions = {
  /**
   * At quit (no CDP available): when a restored scope only saw session inserts/overwrites, keep
   * saved cookies whose exact value and protections still appear unambiguously in the live jar.
   * Removals, persistent replacements, rotated values, and ambiguous twins are dropped.
   */
  preserveUncertain?: boolean
  unrestored?: ReadonlyMap<string, CdpCookie[]>
}

/**
 * The saved cookies with each changed scope's live value. Electron's full list (`cookies.get({})`)
 * has no partition keys, but when a scope's sole restored saved cookie only saw session inserts
 * and overwrites and only one live cookie (a session cookie with matching protections) remains,
 * no other partition arrived, so that row is proven to be the same cookie.
 */
export function savedCookiesAfterChanges(
  saved: ReadonlyMap<string, CdpCookie[]>,
  changedScopes: ReadonlyMap<string, ScopeChange>,
  liveAll: readonly Cookie[],
  options: SavedCookiesAfterChangesOptions = {}
): { cookies: CdpCookie[]; certain: boolean } {
  const liveByScope = groupByScope(liveAll, liveCookieScopeKey)
  let certain = [...changedScopes.keys()].every((key) => saved.has(key))
  const cookies = [...saved].flatMap(([key, savedInScope]) => {
    const change = changedScopes.get(key)
    if (!change) {
      return savedInScope
    }
    const liveInScope = liveByScope.get(key) ?? []
    const liveSession = liveInScope.filter((cookie) => cookie.session === true)
    const [cookie] = savedInScope
    if (
      change === 'value' &&
      savedInScope.length === 1 &&
      !options.unrestored?.has(key) &&
      liveInScope.length === 1 &&
      liveSession.length === 1 &&
      sameCookieAttributes(cookie, liveSession[0])
    ) {
      return [{ ...cookie, value: liveSession[0].value }]
    }
    certain = false
    return options.preserveUncertain && change === 'value' && !options.unrestored?.has(key)
      ? unchangedSavedCookies(savedInScope, liveSession)
      : []
  })
  return { cookies, certain }
}

export function sameSavedCookies(
  a: ReadonlyMap<string, CdpCookie[]>,
  b: ReadonlyMap<string, CdpCookie[]>
): boolean {
  return (
    a.size === b.size &&
    [...a].every(([key, cookies]) => JSON.stringify(cookies) === JSON.stringify(b.get(key)))
  )
}

/**
 * Exact identity (scope + normalized partition). Null for a cookie nothing here can write back:
 * an unusable domain, an opaque partition, or a partition site that isn't http(s).
 */
export function exactCookieIdentity(cookie: CdpCookie): string | null {
  const scope = cdpCookieScopeKey(cookie)
  if (!scope || cookie.partitionKeyOpaque === true) {
    return null
  }
  const partition = readJsonCookiePartition(cookie.partitionKey, false)
  if (partition.status === 'unreadable') {
    return null
  }
  const key =
    partition.status === 'partitioned'
      ? JSON.stringify([
          partition.partitionKey.topLevelSite,
          partition.partitionKey.hasCrossSiteAncestor
        ])
      : 'unpartitioned'
  return `${scope}\0${key}`
}

export function exactCookieIdentitySet(cookies: readonly CdpCookie[]): ReadonlySet<string> {
  const identities = new Set<string>()
  for (const cookie of cookies) {
    const id = exactCookieIdentity(cookie)
    if (id) {
      identities.add(id)
    }
  }
  return identities
}

export type QuitUnrestoredContext = {
  liveAll: readonly Cookie[]
  saved: ReadonlyMap<string, CdpCookie[]>
}

/**
 * `cookies` with each cookie launch couldn't restore added back as saved, unless that exact one is
 * already present. At quit (no partition keys), never substitutes an unverified live value; settles
 * a sole unpartitioned unrestored cookie when a persistent cookie replaced it in that scope.
 */
export function withUnrestoredCookies(
  cookies: CdpCookie[],
  unrestored: ReadonlyMap<string, CdpCookie[]>,
  quitContext?: QuitUnrestoredContext
): CdpCookie[] {
  if (unrestored.size === 0) {
    return cookies
  }
  const present = exactCookieIdentitySet(cookies)
  const presentRefs = new Set<CdpCookie>(cookies)
  const liveByScope = quitContext ? groupByScope(quitContext.liveAll, liveCookieScopeKey) : null
  const missing: CdpCookie[] = []
  for (const [key, members] of unrestored) {
    const liveInScope = liveByScope?.get(key) ?? []
    const settledByPersistentAtQuit =
      quitContext !== undefined &&
      (quitContext.saved.get(key)?.length ?? 0) <= 1 &&
      liveInScope.some((cookie) => cookie.session !== true) &&
      !liveInScope.some((cookie) => cookie.session === true)
    for (const member of members) {
      if (presentRefs.has(member)) {
        continue
      }
      const id = exactCookieIdentity(member)
      if (id !== null && present.has(id)) {
        continue
      }
      if (settledByPersistentAtQuit && !member.partitionKey && !member.partitionKeyOpaque) {
        continue
      }
      missing.push(member)
    }
  }
  return missing.length === 0 ? cookies : [...cookies, ...missing]
}

/** After a CDP read of the live jar: the unrestored cookies it did not show, by exact identity. */
export function withoutObservedUnrestored(
  unrestored: ReadonlyMap<string, CdpCookie[]>,
  live: readonly CdpCookie[]
): Map<string, CdpCookie[]> {
  if (unrestored.size === 0) {
    return new Map()
  }
  const observed = exactCookieIdentitySet(live)
  const remaining = new Map<string, CdpCookie[]>()
  for (const [key, members] of unrestored) {
    const unseen = members.filter((member) => {
      const id = exactCookieIdentity(member)
      return id === null || !observed.has(id)
    })
    if (unseen.length > 0) {
      remaining.set(key, unseen)
    }
  }
  return remaining
}
