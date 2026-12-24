import type { Cookie } from 'electron'
import type { CdpCookie } from './browser-cdp-cookie'
import { CookieSessionFatalError } from './browser-cookie-debugger-session'
import {
  HOST_COOKIE_PREFIX,
  cdpCookieCoordinate,
  coordinateKey,
  identityCoordinate,
  newCoordinateKeyCaches,
  partitionSlotWrites,
  type CookieCoordinate,
  type ProtectedCookieSlot
} from './browser-cookie-coordinate'
import {
  tidyCookiesShadowingImport,
  type ConfirmedImportWrite
} from './browser-cookie-import-shadow-removal'
import type {
  CookieClearIdentity,
  CookieClearPartitionKey,
  CookieImportWriteStore,
  CookiePriority
} from './storage/cookie-store-contracts'
import type { SourcePartitionRead } from './sources/browser-cookie-source-partition'
import { errorMessage } from '../../../shared/errors/error-message'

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
  expired: number
  partitionSkipped: number
  /** Rows that land on the same jar slot as a later row; only the last one is written. */
  slotCollisions: number
  domains: Set<string>
  failure: unknown
}

export function emptyImportWritePhase(): ImportWritePhase {
  return {
    importedCount: 0,
    writeRejected: 0,
    expired: 0,
    partitionSkipped: 0,
    slotCollisions: 0,
    domains: new Set<string>(),
    failure: null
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

function summaryDomain(domain: string): string {
  return domain.startsWith('.') ? domain.slice(1) : domain
}

function firstNonPrintable(value: string): string {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x20 || code > 0x7e) {
      return `pos=${index} char=U+${code.toString(16).padStart(4, '0')}`
    }
  }
  return 'none found'
}

export function isExpiredImportRow(cookie: Pick<ImportedCookieFields, 'expirationDate'>): boolean {
  return cookie.expirationDate !== undefined && cookie.expirationDate <= Date.now() / 1_000
}

const COOKIE_BATCH_SIZE = 250

function isFatalCookieStoreError(err: unknown): boolean {
  if (err instanceof CookieSessionFatalError) {
    return true
  }
  const message = errorMessage(err)
  return /debugger is not attached|target closed|webcontents.*destroyed/i.test(message)
}

type PlannedWrite = {
  cookie: SourceCookieToWrite
  identity: CookieClearIdentity
  coordinate: CookieCoordinate | null
  key: string | null
}

export async function writeImportedCookies(
  store: Pick<
    CookieImportWriteStore,
    'writeCookieIdentity' | 'writeCookieIdentities' | 'readAllCdpCookies' | 'deleteCdpCookie'
  >,
  cookies: readonly SourceCookieToWrite[],
  options: {
    log: (message: string) => void
    protectedSlots?: readonly ProtectedCookieSlot[]
  }
): Promise<ImportWritePhase> {
  const phase = emptyImportWritePhase()
  const caches = newCoordinateKeyCaches()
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
      options.log(
        `  cookie skipped, unreadable partition: domain=${summaryDomain(cookie.domain)} ${plan.reason}`
      )
      continue
    }
    const coordinate = identityCoordinate(plan.identity, caches)
    planned.push({ cookie, identity: plan.identity, coordinate, key: coordinateKey(coordinate) })
  }

  // Rows sharing one jar slot (e.g. differing only by source port) try the last row first,
  // falling back to earlier rows if Chromium rejects or expires the preferred one.
  const { primary: writes, fallbacksByKey } = partitionSlotWrites(planned)
  const nextFallback = (item: PlannedWrite): PlannedWrite | undefined =>
    item.key ? fallbacksByKey.get(item.key)?.pop() : undefined

  const confirmed: ConfirmedImportWrite[] = []
  const confirm = (item: PlannedWrite): void => {
    phase.importedCount += 1
    phase.domains.add(summaryDomain(item.cookie.domain))
    if (item.coordinate && item.key) {
      confirmed.push({ coordinate: item.coordinate, key: item.key, value: item.identity.value })
    }
    if (item.key) {
      const remaining = fallbacksByKey.get(item.key)
      if (remaining && remaining.length > 0) {
        phase.slotCollisions += remaining.length
        fallbacksByKey.delete(item.key)
      }
    }
  }

  const writeOneByOne = async (items: readonly PlannedWrite[]): Promise<void> => {
    for (const item of items) {
      for (let current: PlannedWrite | undefined = item; current; current = nextFallback(current)) {
        const { cookie, identity } = current
        if (isExpiredImportRow(cookie)) {
          phase.expired += 1
          continue
        }
        try {
          await store.writeCookieIdentity(identity)
          confirm(current)
          break
        } catch (err) {
          // A dead debugger session invalidates all remaining writes; fail loud instead of truncating.
          if (isFatalCookieStoreError(err)) {
            throw err
          }
          phase.writeRejected += 1
          phase.failure = err
          if (phase.writeRejected <= 5) {
            options.log(
              `  cookie write REJECTED: domain=${summaryDomain(cookie.domain)} valLen=${cookie.value.length} badChar=${firstNonPrintable(cookie.value)} err=${String(err)}`
            )
          }
        }
      }
    }
  }

  // Batch Network.setCookies returns {} even for store-level rejections, so require jar verification.
  let postWriteSnapshot: readonly CdpCookie[] | undefined
  if (!store.writeCookieIdentities || !store.readAllCdpCookies) {
    await writeOneByOne(writes)
  } else {
    const batchSubmitted: PlannedWrite[] = []
    for (let offset = 0; offset < writes.length; offset += COOKIE_BATCH_SIZE) {
      const liveChunk: PlannedWrite[] = []
      for (const item of writes.slice(offset, offset + COOKIE_BATCH_SIZE)) {
        for (
          let current: PlannedWrite | undefined = item;
          current;
          current = nextFallback(current)
        ) {
          if (isExpiredImportRow(current.cookie)) {
            phase.expired += 1
          } else {
            liveChunk.push(current)
            break
          }
        }
      }
      if (liveChunk.length === 0) {
        continue
      }
      try {
        await store.writeCookieIdentities(liveChunk.map((item) => item.identity))
        batchSubmitted.push(...liveChunk)
      } catch (err) {
        if (isFatalCookieStoreError(err)) {
          throw err
        }
        // Fall back per cookie so one invalid row does not drop the rest of the batch.
        await writeOneByOne(liveChunk)
      }
    }

    if (batchSubmitted.length > 0) {
      const liveCookies = await store.readAllCdpCookies()
      const liveValues = new Map<string, string>()
      for (const live of liveCookies) {
        const key = coordinateKey(cdpCookieCoordinate(live, caches))
        if (key) {
          liveValues.set(key, live.value)
        }
      }
      const unconfirmed: PlannedWrite[] = []
      for (const item of batchSubmitted) {
        if (item.key && liveValues.get(item.key) === item.identity.value) {
          confirm(item)
        } else {
          unconfirmed.push(item)
        }
      }
      if (unconfirmed.length > 0) {
        await writeOneByOne(unconfirmed)
      } else {
        // Reuse the verified snapshot when no subsequent one-by-one write ran.
        postWriteSnapshot = liveCookies
      }
    }
  }

  await tidyCookiesShadowingImport(
    store,
    confirmed,
    writes.map((item) => item.key),
    options.protectedSlots,
    caches,
    options.log,
    postWriteSnapshot
  )

  return phase
}
