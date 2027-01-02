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
import { errorMessage } from '#shared/errors/error-message'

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

type ImportWritePlan =
  | { status: 'write'; identity: CookieClearIdentity }
  | { status: 'skip'; reason: string }

function importedCookieIdentity(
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

function planImportedCookieWrite(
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

type ImportCookieStore = Pick<
  CookieImportWriteStore,
  'writeCookieIdentity' | 'writeCookieIdentities' | 'readAllCdpCookies' | 'deleteCdpCookie'
>

type ImportWriteRun = {
  store: ImportCookieStore
  log: (message: string) => void
  phase: ImportWritePhase
  caches: ReturnType<typeof newCoordinateKeyCaches>
  /** Earlier rows of a jar slot, tried last to first when Chromium refuses the preferred row. */
  fallbacksByKey: Map<string, PlannedWrite[]>
  confirmed: ConfirmedImportWrite[]
}

export async function writeImportedCookies(
  store: ImportCookieStore,
  cookies: readonly SourceCookieToWrite[],
  options: {
    log: (message: string) => void
    protectedSlots?: readonly ProtectedCookieSlot[]
  }
): Promise<ImportWritePhase> {
  const phase = emptyImportWritePhase()
  const caches = newCoordinateKeyCaches()
  const planned = planCookieWrites(cookies, phase, caches, options.log)
  // Rows sharing one jar slot (e.g. differing only by source port) try the last row first,
  // falling back to earlier rows if Chromium rejects or expires the preferred one.
  const { primary: writes, fallbacksByKey } = partitionSlotWrites(planned)
  const run: ImportWriteRun = {
    store,
    log: options.log,
    phase,
    caches,
    fallbacksByKey,
    confirmed: []
  }

  // Batch Network.setCookies returns {} even for store-level rejections, so require jar verification.
  let postWriteSnapshot: readonly CdpCookie[] | undefined
  if (!store.writeCookieIdentities || !store.readAllCdpCookies) {
    await writeOneByOne(run, writes)
  } else {
    const submitted: PlannedWrite[] = []
    for (let offset = 0; offset < writes.length; offset += COOKIE_BATCH_SIZE) {
      const live = writes
        .slice(offset, offset + COOKIE_BATCH_SIZE)
        .flatMap((item) => firstLiveRow(run, item) ?? [])
      if (live.length === 0) {
        continue
      }
      try {
        await store.writeCookieIdentities(live.map((item) => item.identity))
        submitted.push(...live)
      } catch (err) {
        if (isFatalCookieStoreError(err)) {
          throw err
        }
        // Fall back per cookie so one invalid row does not drop the rest of the batch.
        await writeOneByOne(run, live)
      }
    }
    if (submitted.length > 0) {
      const liveCookies = await store.readAllCdpCookies()
      const unconfirmed = confirmKeptWrites(run, submitted, liveCookies)
      if (unconfirmed.length > 0) {
        await writeOneByOne(run, unconfirmed)
      } else {
        // Reuse the verified snapshot when no subsequent one-by-one write ran.
        postWriteSnapshot = liveCookies
      }
    }
  }

  await tidyCookiesShadowingImport(
    store,
    run.confirmed,
    writes.map((item) => item.key),
    options.protectedSlots,
    caches,
    options.log,
    postWriteSnapshot
  )

  return phase
}

function planCookieWrites(
  cookies: readonly SourceCookieToWrite[],
  phase: ImportWritePhase,
  caches: ImportWriteRun['caches'],
  log: ImportWriteRun['log']
): PlannedWrite[] {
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
    const coordinate = identityCoordinate(plan.identity, caches)
    planned.push({ cookie, identity: plan.identity, coordinate, key: coordinateKey(coordinate) })
  }
  return planned
}

function nextFallback(run: ImportWriteRun, item: PlannedWrite): PlannedWrite | undefined {
  return item.key ? run.fallbacksByKey.get(item.key)?.pop() : undefined
}

/** The row itself, or its slot's next one once it has expired. */
function firstLiveRow(
  run: ImportWriteRun,
  item: PlannedWrite | undefined
): PlannedWrite | undefined {
  let current = item
  while (current && isExpiredImportRow(current.cookie)) {
    run.phase.expired += 1
    current = nextFallback(run, current)
  }
  return current
}

function confirmWrite(
  { phase, confirmed, fallbacksByKey }: ImportWriteRun,
  item: PlannedWrite
): void {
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

async function writeOneByOne(run: ImportWriteRun, items: readonly PlannedWrite[]): Promise<void> {
  for (const item of items) {
    let current = firstLiveRow(run, item)
    while (current) {
      try {
        await run.store.writeCookieIdentity(current.identity)
        confirmWrite(run, current)
        break
      } catch (err) {
        // A dead debugger session invalidates all remaining writes; fail loud instead of truncating.
        if (isFatalCookieStoreError(err)) {
          throw err
        }
        recordRejectedWrite(run, current.cookie, err)
      }
      current = firstLiveRow(run, nextFallback(run, current))
    }
  }
}

function recordRejectedWrite(
  { phase, log }: ImportWriteRun,
  cookie: SourceCookieToWrite,
  err: unknown
): void {
  phase.writeRejected += 1
  phase.failure = err
  if (phase.writeRejected <= 5) {
    log(
      `  cookie write REJECTED: domain=${summaryDomain(cookie.domain)} valLen=${cookie.value.length} badChar=${firstNonPrintable(cookie.value)} err=${String(err)}`
    )
  }
}

/** Confirms the batch rows the jar kept and returns the others. */
function confirmKeptWrites(
  run: ImportWriteRun,
  submitted: readonly PlannedWrite[],
  liveCookies: readonly CdpCookie[]
): PlannedWrite[] {
  const liveValues = new Map<string, string>()
  for (const live of liveCookies) {
    const key = coordinateKey(cdpCookieCoordinate(live, run.caches))
    if (key) {
      liveValues.set(key, live.value)
    }
  }
  const unconfirmed: PlannedWrite[] = []
  for (const item of submitted) {
    if (item.key && liveValues.get(item.key) === item.identity.value) {
      confirmWrite(run, item)
    } else {
      unconfirmed.push(item)
    }
  }
  return unconfirmed
}
