import type { CdpCookie } from './browser-cdp-cookie'
import { CookieSessionFatalError } from './browser-cookie-debugger-session'
import {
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
import type { CookieClearIdentity, CookieImportWriteStore } from './storage/cookie-store-contracts'
import {
  emptyImportWritePhase,
  isExpiredImportRow,
  planImportedCookieWrite,
  type ImportWritePhase,
  type SourceCookieToWrite
} from './browser-cookie-import-write-plan'

export {
  emptyImportWritePhase,
  importedCookieIdentity,
  isExpiredImportRow,
  planImportedCookieWrite,
  planImportWrites,
  type ImportedCookieFields,
  type ImportWritePhase,
  type ImportWritePlan,
  type ImportWritePlanResult,
  type ImportWriteSkip,
  type PlannableCookie,
  type SourceCookieToWrite
} from './browser-cookie-import-write-plan'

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

const COOKIE_BATCH_SIZE = 250

function isFatalCookieStoreError(err: unknown): boolean {
  if (err instanceof CookieSessionFatalError) {
    return true
  }
  const message = err instanceof Error ? err.message : String(err)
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
    shouldContinue?: () => boolean
  }
): Promise<ImportWritePhase> {
  const phase = emptyImportWritePhase()
  const shouldContinue = (): boolean => {
    if (options.shouldContinue && !options.shouldContinue()) {
      phase.aborted = true
      return false
    }
    return true
  }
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
      if (!shouldContinue()) {
        return
      }
      for (let current: PlannedWrite | undefined = item; current; current = nextFallback(current)) {
        if (!shouldContinue()) {
          return
        }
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
          if (!shouldContinue()) {
            return
          }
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
      if (!shouldContinue()) {
        break
      }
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
        if (!shouldContinue()) {
          break
        }
        if (isFatalCookieStoreError(err)) {
          throw err
        }
        // Fall back per cookie so one invalid row does not drop the rest of the batch.
        await writeOneByOne(liveChunk)
      }
    }

    if (batchSubmitted.length > 0 && shouldContinue()) {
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

  if (!shouldContinue()) {
    return phase
  }

  await tidyCookiesShadowingImport(
    store,
    confirmed,
    writes.map((item) => item.key),
    options.protectedSlots,
    caches,
    options.log,
    postWriteSnapshot,
    shouldContinue
  )

  return phase
}
