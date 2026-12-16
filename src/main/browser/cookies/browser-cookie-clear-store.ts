import type { Cookie, Session } from 'electron'
import {
  CookieSessionFatalError,
  openCookieDebuggerSession,
  type CookieClearDebugger
} from './browser-cookie-debugger-session'
import { normalizeCookieDomain } from './policy/cookie-domain-normalization'
import type {
  CookieClearIdentity,
  CookieClearPartitionKey,
  CookieClearStore,
  CookieImportWriteStore,
  CookieJarCdpReadStore,
  CookiePriority
} from './storage/cookie-store-contracts'
import { restoreEveryCookieIdentity } from './browser-cookie-identity-restore'
import { normalizeCookiePartitionSite } from './sources/browser-cookie-source-partition'
import { cdpCookiesFromCommand, requireCdpCookies, type CdpCookie } from './browser-cdp-cookie'

export function cdpSameSite(sameSite: Cookie['sameSite']): 'Strict' | 'Lax' | 'None' | undefined {
  if (sameSite === 'strict') {
    return 'Strict'
  }
  if (sameSite === 'no_restriction') {
    return 'None'
  }
  return sameSite === 'lax' ? 'Lax' : undefined
}

function electronSameSite(sameSite: string | undefined): Cookie['sameSite'] {
  if (sameSite === 'Strict' || sameSite === 'None') {
    return sameSite === 'Strict' ? 'strict' : 'no_restriction'
  }
  return sameSite === 'Lax' ? 'lax' : 'unspecified'
}

function partitionKeyFromCdp(cookie: CdpCookie): CookieClearPartitionKey | undefined {
  const opaque = cookie.partitionKeyOpaque
  if (opaque === true || (opaque !== undefined && typeof opaque !== 'boolean')) {
    throw new Error('Could not snapshot cookie identity for an atomic clear')
  }
  const partitionKey = cookie.partitionKey
  if (partitionKey === undefined) {
    return undefined
  }
  const topLevelSite = normalizeCookiePartitionSite(partitionKey?.topLevelSite ?? '')
  if (!topLevelSite || typeof partitionKey?.hasCrossSiteAncestor !== 'boolean') {
    throw new Error('Could not snapshot cookie identity for an atomic clear')
  }
  return {
    topLevelSite,
    hasCrossSiteAncestor: partitionKey.hasCrossSiteAncestor
  }
}

export function cookieScopeKey(
  name: string,
  domain: string | undefined,
  path: string | undefined,
  hostOnly: boolean
): string | null {
  const normalizedDomain = domain ? normalizeCookieDomain(domain) : null
  return normalizedDomain ? JSON.stringify([name, normalizedDomain, path || '/', hostOnly]) : null
}

export function cdpCookieScopeKey(cookie: CdpCookie): string | null {
  return cookieScopeKey(cookie.name, cookie.domain, cookie.path, !cookie.domain?.startsWith('.'))
}

function indexCdpCookies(cookies: readonly CdpCookie[]): Map<string, CdpCookie[]> {
  const index = new Map<string, CdpCookie[]>()
  for (const cookie of cookies) {
    const key = cdpCookieScopeKey(cookie)
    if (!key) {
      continue
    }
    const matches = index.get(key) ?? []
    matches.push(cookie)
    index.set(key, matches)
  }
  return index
}

export function identityFromCdpCookie(url: string, cdpCookie: CdpCookie): CookieClearIdentity {
  const partitionKey = partitionKeyFromCdp(cdpCookie)
  return {
    url,
    name: cdpCookie.name,
    value: cdpCookie.value,
    domain: cdpCookie.domain,
    hostOnly: !cdpCookie.domain?.startsWith('.'),
    path: cdpCookie.path,
    secure: cdpCookie.secure,
    httpOnly: cdpCookie.httpOnly,
    sameSite: electronSameSite(cdpCookie.sameSite),
    ...(cdpCookie.session === true || cdpCookie.expires == null
      ? {}
      : { expirationDate: cdpCookie.expires }),
    ...(partitionKey ? { partitionKey } : {}),
    ...(isCookiePriority(cdpCookie.priority) ? { priority: cdpCookie.priority } : {})
  }
}

function isCookiePriority(value: unknown): value is CookiePriority {
  return value === 'Low' || value === 'Medium' || value === 'High'
}

export function cookieClearIdentitiesFromCdp(
  cookies: readonly { cookie: Cookie; url: string }[],
  cdpCookies: readonly CdpCookie[]
): CookieClearIdentity[] {
  const identities: CookieClearIdentity[] = []
  const seen = new Set<string>()
  const cdpCookieIndex = indexCdpCookies(cdpCookies)
  for (const item of cookies) {
    const key = cookieScopeKey(
      item.cookie.name,
      item.cookie.domain,
      item.cookie.path,
      item.cookie.hostOnly ?? !item.cookie.domain?.startsWith('.')
    )
    const matches = key ? (cdpCookieIndex.get(key) ?? []) : []
    if (matches.length === 0) {
      throw new Error('Could not snapshot cookie identity for an atomic clear')
    }
    for (const match of matches) {
      const key = JSON.stringify([
        item.url,
        match.name,
        match.domain,
        match.path,
        partitionKeyFromCdp(match) ?? null
      ])
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      identities.push(identityFromCdpCookie(item.url, match))
    }
  }
  return identities
}

export function cdpSetCookieParamsFromIdentity(
  identity: CookieClearIdentity
): Record<string, unknown> {
  const sameSite = cdpSameSite(identity.sameSite)
  return {
    url: identity.url,
    name: identity.name,
    value: identity.value,
    ...(identity.hostOnly ? {} : { domain: identity.domain }),
    ...(identity.path ? { path: identity.path } : {}),
    secure: identity.secure,
    httpOnly: identity.httpOnly,
    ...(sameSite ? { sameSite } : {}),
    ...(identity.expirationDate ? { expires: identity.expirationDate } : {}),
    ...(identity.partitionKey ? { partitionKey: identity.partitionKey } : {}),
    ...(identity.priority ? { priority: identity.priority } : {})
  }
}

function cdpSetCookieSucceeded(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || !('success' in value)) {
    return true
  }
  return value.success !== false
}

async function snapshotClearIdentitiesFromCdp(
  cookieDebugger: CookieClearDebugger,
  cookies: readonly { cookie: Cookie; url: string }[]
): Promise<CookieClearIdentity[]> {
  const result = await cookieDebugger.sendCommand('Network.getAllCookies')
  return cookieClearIdentitiesFromCdp(cookies, cdpCookiesFromCommand(result))
}

async function writeIdentityWithCdp(
  cookieDebugger: CookieClearDebugger,
  identity: CookieClearIdentity,
  failureLabel: string
): Promise<void> {
  const result = await cookieDebugger.sendCommand(
    'Network.setCookie',
    cdpSetCookieParamsFromIdentity(identity)
  )
  // Network.setCookie can report failure in its reply without throwing.
  if (!cdpSetCookieSucceeded(result)) {
    throw new Error(`Could not ${failureLabel} cookie ${identity.name}`)
  }
}

export type CookieClearStoreOptions = {
  signal?: AbortSignal
  canWrite?: () => boolean
  beforeFirstWrite?: () => void
}

export function openCookieClearStore(
  targetSession: Session,
  options?: CookieClearStoreOptions
): CookieClearStore & CookieImportWriteStore & CookieJarCdpReadStore & { dispose: () => void } {
  const { attach, dispose } = openCookieDebuggerSession(targetSession, { signal: options?.signal })
  const assertCanWrite = (): void => {
    if (options?.signal?.aborted || (options?.canWrite && !options.canWrite())) {
      dispose()
      throw new CookieSessionFatalError('Cookie mutation was canceled')
    }
  }
  let beforeFirstWrite = options?.beforeFirstWrite
  const authorizeSubmission = (): void => {
    assertCanWrite()
    if (beforeFirstWrite) {
      try {
        beforeFirstWrite()
        beforeFirstWrite = undefined
      } catch (cause) {
        throw new CookieSessionFatalError('Could not invalidate staged cookies', { cause })
      }
    }
  }
  return {
    get: (filter) => targetSession.cookies.get(filter),
    remove: (url, name) => targetSession.cookies.remove(url, name),
    snapshotClearIdentities: async (cookies) =>
      snapshotClearIdentitiesFromCdp((await attach()).debugger, cookies),
    restoreClearIdentities: async (identities) => {
      const cookieDebugger = (await attach()).debugger
      await restoreEveryCookieIdentity(identities, (identity) => {
        assertCanWrite()
        return writeIdentityWithCdp(cookieDebugger, identity, 'restore')
      })
    },
    writeCookieIdentity: async (identity) => {
      const cookieDebugger = (await attach()).debugger
      authorizeSubmission()
      return writeIdentityWithCdp(cookieDebugger, identity, 'import')
    },
    writeCookieIdentities: async (identities) => {
      if (identities.length === 0) {
        return
      }
      const cookieDebugger = (await attach()).debugger
      authorizeSubmission()
      await cookieDebugger.sendCommand('Network.setCookies', {
        cookies: identities.map(cdpSetCookieParamsFromIdentity)
      })
    },
    readAllCdpCookies: async () =>
      requireCdpCookies(await (await attach()).debugger.sendCommand('Network.getAllCookies')),
    // Matches name, exact domain spelling, path and partition only; never a wider family.
    deleteCdpCookie: async (slot) => {
      const cookieDebugger = (await attach()).debugger
      assertCanWrite()
      await cookieDebugger.sendCommand('Network.deleteCookies', { ...slot })
    },
    dispose
  }
}
