import { isIP } from 'node:net'
import type { Cookie } from 'electron'
import {
  HOST_COOKIE_PREFIX,
  coordinateKey,
  type CookieCoordinate
} from './browser-cookie-coordinate'
import type {
  CookieClearIdentity,
  CookieClearPartitionKey,
  CookiePriority
} from './storage/cookie-store-contracts'
import type { SourcePartitionRead } from './sources/browser-cookie-source-partition'

export type ImportedCookieFields = {
  url: string
  name: string
  value: string
  domain: string
  path: string
  secure: boolean
  httpOnly: boolean
  sameSite: Cookie['sameSite']
  expirationDate: number | undefined
  priority?: CookiePriority
}

export type ImportWritePlan =
  | { status: 'write'; identity: CookieClearIdentity }
  | { status: 'skip'; reason: string }

export function importedCookieIdentity(
  cookie: ImportedCookieFields,
  partitionKey: CookieClearPartitionKey | undefined
): CookieClearIdentity {
  // Source host-only cookies must omit domain in CDP to avoid widening their scope.
  const isHostPrefixed = cookie.name.startsWith(HOST_COOKIE_PREFIX)
  // Chromium rejects SameSite=None without Secure; downgrade legacy/Firefox unset rows to unspecified.
  const sameSite =
    cookie.sameSite === 'no_restriction' && !cookie.secure ? 'unspecified' : cookie.sameSite
  return {
    url: cookie.url,
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    hostOnly: isHostPrefixed || !cookie.domain.startsWith('.'),
    path: isHostPrefixed ? '/' : cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite,
    ...(cookie.expirationDate === undefined ? {} : { expirationDate: cookie.expirationDate }),
    ...(partitionKey ? { partitionKey } : {}),
    ...(cookie.priority ? { priority: cookie.priority } : {})
  }
}

export function planImportedCookieWrite(
  cookie: ImportedCookieFields,
  partition: SourcePartitionRead
): ImportWritePlan {
  if (partition.status === 'unreadable') {
    return { status: 'skip', reason: partition.reason }
  }
  return {
    status: 'write',
    identity: importedCookieIdentity(
      cookie,
      partition.status === 'partitioned' ? partition.partitionKey : undefined
    )
  }
}

export type SourceCookieToWrite = ImportedCookieFields & { partition: SourcePartitionRead }

// Chromium can narrow a domain to host-only and escape the path when it stores a cookie.
export function relocatedCookieKey(slot: CookieCoordinate | null): string | null {
  if (!slot) {
    return null
  }
  const hostOnly = slot.hostOnly || !slot.domain.includes('.') || isIP(slot.domain) !== 0
  const path = slot.path.startsWith('/')
    ? slot.path.toWellFormed().replace(/[^!-~]/gu, encodeURIComponent)
    : '/'
  return hostOnly === slot.hostOnly && path === slot.path
    ? null
    : coordinateKey({ ...slot, hostOnly, path })
}

export type ImportWritePhase = {
  importedCount: number
  writeRejected: number
  expired: number
  partitionSkipped: number
  /** Rows that land on the same jar slot as a later row; only the last one is written. */
  slotCollisions: number
  domains: Set<string>
  failure: unknown
  aborted: boolean
}

export function emptyImportWritePhase(): ImportWritePhase {
  return {
    importedCount: 0,
    writeRejected: 0,
    expired: 0,
    partitionSkipped: 0,
    slotCollisions: 0,
    domains: new Set<string>(),
    failure: null,
    aborted: false
  }
}

export type PlannableCookie = { domain: string; partition: SourcePartitionRead }

export type ImportWriteSkip<T extends PlannableCookie = SourceCookieToWrite> = {
  cookie: T
  reason: string
}

export type ImportWritePlanResult<T extends PlannableCookie = SourceCookieToWrite> = {
  writes: T[]
  skips: ImportWriteSkip<T>[]
}

export function planImportWrites<T extends PlannableCookie>(
  cookies: readonly T[]
): ImportWritePlanResult<T> {
  const writes: T[] = []
  const skips: ImportWriteSkip<T>[] = []
  for (const cookie of cookies) {
    if (cookie.partition.status === 'unreadable') {
      skips.push({ cookie, reason: cookie.partition.reason })
    } else {
      writes.push(cookie)
    }
  }
  return { writes, skips }
}

export function isExpiredImportRow(cookie: Pick<ImportedCookieFields, 'expirationDate'>): boolean {
  return cookie.expirationDate !== undefined && cookie.expirationDate <= Date.now() / 1_000
}
