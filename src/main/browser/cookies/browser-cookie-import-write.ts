import {
  cookieFingerprint,
  writtenFingerprint,
  type CookieImportChanges
} from './refresh/cookie-import-fingerprints'
import type { CdpCookie } from './browser-cdp-cookie'
import { isFatalCookieStoreError } from './browser-cookie-debugger-session'
import {
  cdpCookieCoordinate,
  coordinateKey,
  cookieValuesByKey,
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
  relocatedCookieKey,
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

type PlannedWrite = {
  cookie: SourceCookieToWrite
  identity: CookieClearIdentity
  coordinate: CookieCoordinate | null
  key: string | null
  relocatedKey: string | null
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
    changes?: CookieImportChanges
    canRefresh?: (snapshot?: readonly CdpCookie[]) => Promise<boolean>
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
    planned.push({
      cookie,
      identity: plan.identity,
      coordinate,
      key: coordinateKey(coordinate),
      relocatedKey: relocatedCookieKey(coordinate)
    })
  }

  // Rows sharing one jar slot (e.g. differing only by source port) try the last row first,
  // falling back to earlier rows if Chromium rejects or expires the preferred one.
  const { primary: writes, fallbacksByKey } = partitionSlotWrites(planned)
  const nextFallback = (item: PlannedWrite): PlannedWrite | undefined =>
    item.key ? fallbacksByKey.get(item.key)?.pop() : undefined

  if (!shouldContinue() || writes.length === 0) {
    return phase
  }
  const indexJar = (cookies: readonly CdpCookie[]): Map<string, CdpCookie> => {
    const byKey = new Map<string, CdpCookie>()
    for (const cookie of cookies) {
      const key = coordinateKey(cdpCookieCoordinate(cookie, caches))
      if (key) {
        byKey.set(key, cookie)
      }
    }
    return byKey
  }
  const snapshot = await store.readAllCdpCookies?.()
  const before = cookieValuesByKey(snapshot ?? [], caches)
  if (options.canRefresh && !(await options.canRefresh(snapshot))) {
    phase.aborted = true
    return phase
  }
  const unchanged = (item: PlannedWrite, live: Map<string, string> | null): boolean => {
    const matches = (key: string): boolean => live !== null && live.get(key) === before.get(key)
    if (item.key && matches(item.key) && (!item.relocatedKey || matches(item.relocatedKey))) {
      return true
    }
    phase.writeRejected += 1
    phase.slotCollisions += item.key ? (fallbacksByKey.get(item.key)?.length ?? 0) : 0
    return false
  }
  const confirmed: ConfirmedImportWrite[] = []
  const confirm = (item: PlannedWrite, live?: CdpCookie): void => {
    phase.importedCount += 1
    phase.domains.add(summaryDomain(item.cookie.domain))
    if (item.coordinate && item.key) {
      confirmed.push({ coordinate: item.coordinate, key: item.key, value: item.identity.value })
      options.changes?.written.push(
        live ? cookieFingerprint(live) : writtenFingerprint(item.identity, item.coordinate)
      )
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
        if (!shouldContinue()) {
          return
        }
        const { cookie, identity } = current
        const live = store.readAllCdpCookies
          ? cookieValuesByKey(await store.readAllCdpCookies(), caches, identity.name)
          : null
        if (!shouldContinue()) {
          return
        }
        if ((live || current !== item) && !unchanged(current, live)) {
          break
        }
        if (isExpiredImportRow(cookie)) {
          phase.expired += 1
          continue
        }
        try {
          await store.writeCookieIdentity(identity)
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
          continue
        }
        if (store.readAllCdpCookies && current.key && current.relocatedKey) {
          const after = indexJar(await store.readAllCdpCookies())
          const observed = [after.get(current.relocatedKey), after.get(current.key)].find(
            (row) => row?.value === identity.value
          )
          if (!observed) {
            phase.writeRejected += 1
            break
          }
          confirm(current, observed)
        } else {
          confirm(current)
        }
        break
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
      const singles: PlannedWrite[] = []
      for (const item of writes.slice(offset, offset + COOKIE_BATCH_SIZE)) {
        if (!item.key || fallbacksByKey.has(item.key) || item.relocatedKey) {
          singles.push(item)
        } else {
          liveChunk.push(item)
        }
      }
      if (singles.length) {
        await writeOneByOne(singles)
      }
      if (liveChunk.length === 0 || !shouldContinue()) {
        continue
      }
      const live = cookieValuesByKey(await store.readAllCdpCookies(), caches)
      const batch = liveChunk.filter((item) => {
        if (isExpiredImportRow(item.cookie)) {
          phase.expired += 1
          return false
        }
        return unchanged(item, live)
      })
      if (batch.length === 0 || !shouldContinue()) {
        continue
      }
      try {
        await store.writeCookieIdentities(batch.map((item) => item.identity))
        batchSubmitted.push(...batch)
      } catch (err) {
        if (!shouldContinue()) {
          break
        }
        if (isFatalCookieStoreError(err)) {
          throw err
        }
        // Fall back per cookie so one invalid row does not drop the rest of the batch.
        await writeOneByOne(batch)
      }
    }

    if (batchSubmitted.length > 0 && shouldContinue()) {
      postWriteSnapshot = await store.readAllCdpCookies()
      const live = indexJar(postWriteSnapshot)
      for (const item of batchSubmitted) {
        const cookie = item.key ? live.get(item.key) : undefined
        if (cookie?.value === item.identity.value) {
          confirm(item, cookie)
        } else {
          // A silent rejection is indistinguishable from a page deleting or rotating the login.
          phase.writeRejected += 1
        }
      }
    }
  }

  if (!shouldContinue()) {
    return phase
  }

  await tidyCookiesShadowingImport(
    store,
    confirmed,
    writes.flatMap((item) => [item.key, item.relocatedKey]),
    options.protectedSlots,
    caches,
    options.log,
    { liveCookies: postWriteSnapshot, shouldContinue, before, removed: options.changes?.removed }
  )

  return phase
}
