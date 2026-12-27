import {
  closeSync,
  fchmodSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { open, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { finalHangMarkerPath } from './hang-final-marker'
import {
  asHangObservations,
  emptyHangObservations,
  latestHangMarker,
  mergeHangObservations,
  parseLegacyHangMarker,
  retainHangObservation,
  type HangDetectionMarker,
  type HangObservation,
  type HangObservationCollection
} from './hang-observations'

export type { HangDetectionMarker } from './hang-observations'
export type StoredHangMarker = HangDetectionMarker | HangObservationCollection

export function hangDetectionMarkerPath(userDataPath: string): string {
  return join(userDataPath, 'main-thread-hang.json')
}

function serializeHangDetectionMarker(marker: StoredHangMarker): string {
  const collection = 'version' in marker ? asHangObservations(marker) : null
  if (
    'version' in marker &&
    (!collection || collection.observations.length !== marker.observations.length)
  ) {
    throw new Error('Invalid hang observations')
  }
  const text = JSON.stringify(
    collection ? { ...latestHangMarker(collection), ...collection } : marker
  )
  if (Buffer.byteLength(text) > 32 * 1024) {
    throw new Error('Hang observations exceed byte bound')
  }
  return text
}

export function writeHangDetectionMarker(markerPath: string, marker: StoredHangMarker): void {
  const text = serializeHangDetectionMarker(marker)
  const temporaryPath = `${markerPath}.tmp`
  const fd = openSync(temporaryPath, 'w', 0o600)
  try {
    fchmodSync(fd, 0o600)
    writeFileSync(fd, text)
  } finally {
    closeSync(fd)
  }
  renameSync(temporaryPath, markerPath)
}

/** The watchdog's write: a stalled disk must not block the loop that escalates and spawns sample. */
export async function writeHangDetectionMarkerAsync(
  markerPath: string,
  marker: StoredHangMarker,
  // Tests hold the rename here to reproduce a quit landing while it is in flight.
  renameFile: (from: string, to: string) => Promise<void> = rename
): Promise<void> {
  const text = serializeHangDetectionMarker(marker)
  const temporaryPath = `${markerPath}.async.tmp`
  const file = await open(temporaryPath, 'w', 0o600)
  try {
    await file.chmod(0o600)
    await file.writeFile(text)
  } finally {
    await file.close()
  }
  await renameFile(temporaryPath, markerPath)
}

export function readAvailableHangDetectionMarker(
  markerPath: string
): StoredHangMarker | null | undefined {
  let raw: string
  try {
    if (statSync(markerPath).size > 64 * 1024) {
      return null
    }
    raw = readFileSync(markerPath, 'utf8')
  } catch (error) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
      ? null
      : undefined
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed && 'version' in parsed && parsed.version === 1) {
      const collection = Buffer.byteLength(raw) <= 32 * 1024 ? asHangObservations(parsed) : null
      return collection ? { ...latestHangMarker(collection), ...collection } : null
    }
    return parseLegacyHangMarker(parsed)
  } catch {
    return null
  }
}

export function consumeHangDetectionMarker(markerPath: string): StoredHangMarker | null {
  const marker = readAvailableHangDetectionMarker(markerPath)
  // Retry unavailable reads next startup; only successfully inspected files are consumable.
  if (marker === undefined) {
    return null
  }
  try {
    rmSync(markerPath, { force: true })
  } catch {
    // A marker that cannot be deleted may produce a duplicate breadcrumb, but cannot block startup.
  }
  return marker
}

export type HangMarkerWriter = {
  /** `transition` marks a new fact, tried at once even in backoff; repeats of known state wait. */
  write: (marker: StoredHangMarker, options?: { transition?: boolean }) => void
  /** Resolves once all currently queued async writes finish (whether they succeed or fail). */
  settled: () => Promise<void>
  /** Retries writing the latest state when a prior write failed and no write is active. */
  retryIfUnsettled: (marker: StoredHangMarker) => void
  /** If the marker may lag the newest state (or `force`), write it synchronously to `.final` and send later saves there directly. */
  flushPending: (
    marker: StoredHangMarker,
    options?: { force?: boolean; respectBackoff?: boolean }
  ) => void
}

export const HANG_MARKER_PERSIST_WAIT_MS = 250
const RETRY_BACKOFF_MS = [5_000, 15_000, 60_000, 300_000] as const

/** Waits up to `timeoutMs` for queued marker writes to settle before spawning external probes. */
export function waitForHangMarkerSettled(
  writer: Pick<HangMarkerWriter, 'settled'> | null,
  timeoutMs: number = HANG_MARKER_PERSIST_WAIT_MS
): Promise<void> {
  if (!writer) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    let done = false
    const finish = (): void => {
      if (done) {
        return
      }
      done = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(finish, timeoutMs)
    timer.unref?.()
    void writer.settled().then(finish)
  })
}

/** Coalesces watchdog writes: one in flight, the newest marker wins, nothing blocks the caller. */
export function createHangMarkerWriter(
  markerPath: string,
  // Injected so only the worker entry, which may block at shutdown, holds the sync writer.
  writeSync: (path: string, marker: StoredHangMarker) => void,
  renameFile?: (from: string, to: string) => Promise<void>
): HangMarkerWriter {
  let latest: StoredHangMarker | null = null
  let writing = false
  // Non-zero when the latest write failed, so retries back off and shutdown still flushes.
  let failedAttempts = 0
  let nextRetryAt = 0
  // Survives later repeats that replace `latest`, since those carry the transition too.
  let transitionQueued = false
  // Once an async write stalls or fails on macOS, every save goes directly to `.final` so it stays newest.
  let directSync = false
  const idleWaiters: (() => void)[] = []
  const isBackedOff = (): boolean =>
    !transitionQueued && failedAttempts > 0 && Date.now() < nextRetryAt
  const needsSync = (): boolean =>
    failedAttempts > 0 || (!directSync && (writing || latest !== null))
  const recordFailure = (startedAt: number): void => {
    const delayMs =
      RETRY_BACKOFF_MS[Math.min(failedAttempts, RETRY_BACKOFF_MS.length - 1)] ?? 300_000
    failedAttempts += 1
    nextRetryAt = startedAt + delayMs
  }
  const writeFinalSync = (marker: StoredHangMarker): void => {
    // A separate file: an already-submitted async rename can land after this and must not undo it.
    latest = null
    transitionQueued = false
    if (!directSync) {
      failedAttempts = 0
      directSync = true
    }
    try {
      writeSync(finalHangMarkerPath(markerPath), marker)
      failedAttempts = 0
      nextRetryAt = 0
    } catch {
      recordFailure(Date.now())
    }
    for (const resolve of idleWaiters.splice(0)) {
      resolve()
    }
  }
  const run = (): void => {
    const marker = latest
    if (directSync || !marker || isBackedOff()) {
      for (const resolve of idleWaiters.splice(0)) {
        resolve()
      }
      return
    }
    latest = null
    if (transitionQueued) {
      transitionQueued = false
      // Its own retries start from the shortest delay, not one earned by older failures.
      failedAttempts = 0
    }
    writing = true
    const attemptStartedAt = Date.now()
    void writeHangDetectionMarkerAsync(markerPath, marker, renameFile)
      .then(
        () => {
          if (!directSync) {
            failedAttempts = 0
            nextRetryAt = 0
          }
        },
        () => {
          if (!directSync) {
            recordFailure(attemptStartedAt)
          }
        }
      )
      .finally(() => {
        writing = false
        if (!directSync) {
          run()
        }
      })
  }
  return {
    write: (marker, options) => {
      if (directSync) {
        if (options?.transition) {
          failedAttempts = 0
        } else if (isBackedOff()) {
          return
        }
        writeFinalSync(marker)
        return
      }
      latest = marker
      transitionQueued ||= options?.transition === true
      if (!writing && !isBackedOff()) {
        run()
      }
    },
    settled: () =>
      directSync || !writing
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            idleWaiters.push(resolve)
          }),
    retryIfUnsettled: (marker) => {
      if (directSync) {
        if (failedAttempts > 0 && !isBackedOff()) {
          writeFinalSync(marker)
        }
        return
      }
      if (writing || isBackedOff() || (failedAttempts === 0 && latest === null)) {
        return
      }
      latest ??= marker
      run()
    },
    flushPending: (marker, options) => {
      if (!needsSync() && !options?.force) {
        return
      }
      if (directSync && options?.respectBackoff && isBackedOff()) {
        return
      }
      writeFinalSync(marker)
    }
  }
}

export function createHangObservationStore(
  markerPath: string,
  // Injected so only the worker entry holds sync marker reads/writes under main-blocking ratchets.
  readAvailable: (path: string) => StoredHangMarker | null | undefined,
  writeSync: (path: string, marker: StoredHangMarker) => void,
  renameFile?: (from: string, to: string) => Promise<void>,
  syncFallback: boolean = false
): {
  find: (id: string) => HangObservation | undefined
  findLast: (predicate: (item: HangObservation) => boolean) => HangObservation | undefined
  add: (record: HangObservation, live: boolean, activeId: string | null) => boolean
  update: (id: string, change: Partial<HangObservation>, activeId: string | null) => boolean
  waitSettled: (timeoutMs?: number) => Promise<void>
  retryIfUnsettled: () => void
  flushPending: () => void
} {
  const initial = readAvailable(markerPath)
  let observations = asHangObservations(initial) ?? emptyHangObservations()
  let existingUnavailable = initial === undefined
  const writer = markerPath ? createHangMarkerWriter(markerPath, writeSync, renameFile) : null
  const hasUnsavedUnavailable = (): boolean =>
    existingUnavailable && observations.observations.length > 0
  // Neither the read nor the queued async write throws, so a failure cannot stop the observer.
  const save = (activeId: string | null, transition: boolean): boolean => {
    if (!writer) {
      return false
    }
    if (existingUnavailable) {
      const existing = markerPath ? readAvailable(markerPath) : null
      if (existing === undefined) {
        return false
      }
      const stored = asHangObservations(existing) ?? emptyHangObservations()
      observations = mergeHangObservations(stored, observations, activeId)
      existingUnavailable = false
    }
    writer.write(observations, { transition })
    return true
  }
  const persistNow = (): void => {
    if (!writer) {
      return
    }
    const force = hasUnsavedUnavailable()
    writer.flushPending(observations, { force, respectBackoff: true })
    if (force) {
      existingUnavailable = false
    }
  }
  const find = (id: string): HangObservation | undefined =>
    observations.observations.find((item) => item.id === id)
  return {
    find,
    findLast: (predicate) => observations.observations.findLast(predicate),
    add: (record, live, activeId) => {
      observations = retainHangObservation(observations, record, { reserve: live })
      return save(activeId, true)
    },
    update: (id, change, activeId) => {
      const record = find(id)
      if (!record) {
        return false
      }
      observations = retainHangObservation(observations, { ...record, ...change })
      // Tick stamps recur on every check, so only they wait out a failing disk's backoff.
      const transition = Object.keys(change).some((key) => key !== 'watchdogTickAt')
      return save(activeId, transition)
    },
    waitSettled: (timeoutMs) =>
      syncFallback
        ? waitForHangMarkerSettled(writer, timeoutMs).then(persistNow)
        : waitForHangMarkerSettled(writer, timeoutMs),
    retryIfUnsettled: () => {
      if (!existingUnavailable) {
        writer?.retryIfUnsettled(observations)
      }
    },
    flushPending: () =>
      writer?.flushPending(observations, { force: syncFallback && hasUnsavedUnavailable() })
  }
}
