import type { Cookie } from 'electron'
import {
  HOST_COOKIE_PREFIX,
  coordinateKey,
  identityCoordinate,
  importDestinationKey,
  type CoordinateKeyCaches,
  type CookieCoordinate
} from './browser-cookie-coordinate'
import { cookieImportSiteFilter } from './policy/cookie-import-site-filter'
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

export type ImportWritePhase = {
  importedCount: number
  writeRejected: number
  concurrentChanges: number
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
    concurrentChanges: 0,
    expired: 0,
    partitionSkipped: 0,
    slotCollisions: 0,
    domains: new Set<string>(),
    failure: null,
    aborted: false
  }
}

export function summaryDomain(domain: string): string {
  return domain.startsWith('.') ? domain.slice(1) : domain
}

export type PlannedWrite = {
  cookie: SourceCookieToWrite
  identity: CookieClearIdentity
  coordinate: CookieCoordinate
  key: string
  sourceKey: string
}

export function planDestinationWrites(
  cookies: readonly SourceCookieToWrite[],
  sites: readonly string[] | undefined,
  caches: CoordinateKeyCaches,
  phase: ImportWritePhase,
  log: (message: string) => void
): PlannedWrite[] {
  const eligible = cookieImportSiteFilter(sites)
  const planned: PlannedWrite[] = []

  for (const cookie of cookies) {
    // Chromium treats an expired set as deletion of the destination coordinate.
    if (isExpiredImportRow(cookie)) {
      phase.expired += 1
      continue
    }
    const plan = planImportedCookieWrite(cookie, cookie.partition)
    if (plan.status === 'skip') {
      phase.partitionSkipped += 1
      log(
        `  cookie skipped, unreadable partition: domain=${summaryDomain(cookie.domain)} ${plan.reason}`
      )
      continue
    }
    if (eligible && !eligible(cookie.domain)) {
      phase.concurrentChanges += 1
      continue
    }
    const coordinate = identityCoordinate(plan.identity, caches)
    const key = importDestinationKey(coordinate)
    const sourceKey = coordinateKey(coordinate)
    if (!coordinate || !key || !sourceKey) {
      phase.writeRejected += 1
      continue
    }
    planned.push({ cookie, identity: plan.identity, coordinate, key, sourceKey })
  }
  return planned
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
