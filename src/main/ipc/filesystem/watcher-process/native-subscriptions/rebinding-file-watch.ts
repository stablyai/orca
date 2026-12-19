import { statSync, watch, type BigIntStats, type FSWatcher } from 'node:fs'
import { stat } from 'node:fs/promises'

// macOS file watches avoid recursive FSEvents churn, but bind an inode; refresh after events/sweeps to follow atomic replacement or creation.

export type RebindingFileWatch = {
  /** Re-stats the path, rebinding and reporting a change if it differs from the last look. */
  refresh: () => Promise<void>
  isBound: () => boolean
  close: () => Promise<void>
}

// macOS mmap reads emit vnode noise; coalesce until stat proves change, backing off noisy events and resetting on real writes.
const EVENT_COALESCE_MS = 200
const MAX_EVENT_COALESCE_MS = 1_600
// Verify on a later loop turn: registration is asynchronous and an earlier stat may miss replacement before binding.
const BIND_VERIFY_DELAY_MS = 50

type FileSnapshot = { identity: string; stamp: string }
type SnapshotRead =
  | { kind: 'snapshot'; snapshot: FileSnapshot | null }
  | { kind: 'unreadable'; error: Error }

// Node error closes handles without close events; later close() may do nothing, so bound the wait.
const WATCHER_CLOSE_TIMEOUT_MS = 1_000

export function closeFileSystemWatcher(watcher: FSWatcher): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  const timer = setTimeout(resolve, WATCHER_CLOSE_TIMEOUT_MS)
  timer.unref?.()
  watcher.once('close', resolve)
  watcher.once('error', () => resolve())
  try {
    watcher.close()
  } catch {
    resolve()
  }
  return promise.finally(() => clearTimeout(timer))
}

function fileSnapshot(entry: BigIntStats): FileSnapshot {
  return {
    // Volumes without inode ids fall back to birth time, which a rename-replace also changes.
    identity:
      entry.ino !== 0n ? `${entry.dev}:${entry.ino}` : `${entry.dev}:birth:${entry.birthtimeNs}`,
    stamp: `${entry.size}:${entry.mtimeNs}:${entry.ctimeNs}`
  }
}

function isMissingPathError(error: unknown): boolean {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

export type RebindingFileChangeType = 'create' | 'update' | 'delete'

function createRebindingFileWatch(
  path: string,
  onChange: (type: RebindingFileChangeType) => void,
  onError: (error: Error) => void,
  initial: { deferred: boolean; snapshot: FileSnapshot | null },
  reportUnboundError?: (error: Error) => void
): RebindingFileWatch {
  let watcher: FSWatcher | null = null
  let boundIdentity: string | null = null
  let lastSeen = initial.snapshot
  let seeded = !initial.deferred
  let closed = false
  let refreshing: Promise<void> | null = null
  let refreshAgain = false
  let coalesceTimer: ReturnType<typeof setTimeout> | undefined
  let coalesceMs = EVENT_COALESCE_MS
  let verifyTimer: ReturnType<typeof setTimeout> | undefined
  const closing = new Set<Promise<void>>()

  const unbind = (): void => {
    const current = watcher
    watcher = null
    boundIdentity = null
    if (current) {
      const pending = closeFileSystemWatcher(current).finally(() => closing.delete(pending))
      closing.add(pending)
    }
  }

  const scheduleCoalescedRefresh = (): void => {
    if (coalesceTimer === undefined) {
      coalesceTimer = setTimeout(() => {
        coalesceTimer = undefined
        coalesceMs = Math.min(coalesceMs * 2, MAX_EVENT_COALESCE_MS)
        void refresh()
      }, coalesceMs)
      coalesceTimer.unref?.()
    }
  }

  const bind = (identity: string): 'bound' | 'missing' | 'error' => {
    try {
      const next = watch(path, { persistent: false }, () => {
        if (!closed && watcher === next) {
          // Disarm until refresh so hot reads coalesce; the stat still covers writes made meanwhile.
          unbind()
          scheduleCoalescedRefresh()
        }
      })
      next.on('error', (error) => {
        if (!closed && watcher === next) {
          // The runtime already closed it; close() would wait for a 'close' that never comes.
          watcher = null
          boundIdentity = null
          onError(error)
        }
      })
      watcher = next
      boundIdentity = identity
      clearTimeout(verifyTimer)
      verifyTimer = setTimeout(() => void refresh(), BIND_VERIFY_DELAY_MS)
      verifyTimer.unref?.()
      return 'bound'
    } catch (error) {
      if (isMissingPathError(error)) {
        return 'missing'
      }
      onError(toError(error))
      return 'error'
    }
  }

  const readSnapshot = async (): Promise<SnapshotRead> => {
    try {
      return { kind: 'snapshot', snapshot: fileSnapshot(await stat(path, { bigint: true })) }
    } catch (error) {
      return isMissingPathError(error)
        ? { kind: 'snapshot', snapshot: null }
        : { kind: 'unreadable', error: toError(error) }
    }
  }

  const reportLostBinding = (): void => {
    reportUnboundError?.(new Error(`File disappeared before its watch could be bound: ${path}`))
  }

  const refreshOnce = async (): Promise<void> => {
    const read = await readSnapshot()
    if (closed) {
      return
    }
    if (read.kind === 'unreadable') {
      if (watcher === null) {
        reportUnboundError?.(read.error)
      }
      return
    }
    const current = read.snapshot
    if (!seeded) {
      seeded = true
      if (current && bind(current.identity) === 'missing') {
        lastSeen = null
        reportLostBinding()
      } else {
        lastSeen = current
      }
      return
    }
    const previous = lastSeen
    let next = current
    let bindResult: ReturnType<typeof bind> | undefined
    if (next?.identity !== boundIdentity) {
      unbind()
      if (next) {
        // Read identity before binding so a racing replacement produces a safe verification mismatch.
        bindResult = bind(next.identity)
        if (bindResult === 'missing') {
          next = null
        }
      }
    }
    if (closed) {
      return
    }
    const changed = next?.identity !== previous?.identity || next?.stamp !== previous?.stamp
    lastSeen = next
    if (changed) {
      coalesceMs = EVENT_COALESCE_MS
      const changeType: RebindingFileChangeType =
        previous === null ? 'create' : next === null ? 'delete' : 'update'
      onChange(changeType)
    } else if (bindResult === 'missing') {
      reportLostBinding()
    }
  }

  const refresh = (): Promise<void> => {
    if (refreshing) {
      refreshAgain = true
      return refreshing
    }
    refreshing = (async () => {
      do {
        refreshAgain = false
        await refreshOnce()
      } while (refreshAgain && !closed)
    })().finally(() => {
      refreshing = null
    })
    return refreshing
  }

  if (initial.deferred) {
    void refresh()
  } else if (initial.snapshot) {
    bind(initial.snapshot.identity)
  }

  return {
    refresh,
    isBound: () => watcher !== null,
    close: async () => {
      closed = true
      clearTimeout(coalesceTimer)
      clearTimeout(verifyTimer)
      unbind()
      await Promise.all(closing)
    }
  }
}

export function watchFileAcrossReplacement(
  path: string,
  onChange: (type: RebindingFileChangeType) => void,
  onError: (error: Error) => void,
  options?: { deferInitialBind?: boolean }
): RebindingFileWatch {
  if (options?.deferInitialBind) {
    return createRebindingFileWatch(path, onChange, onError, { deferred: true, snapshot: null })
  }
  let snapshot: FileSnapshot | null = null
  try {
    snapshot = fileSnapshot(statSync(path, { bigint: true }))
  } catch {}
  return createRebindingFileWatch(path, onChange, onError, { deferred: false, snapshot })
}

export function watchFileAcrossReplacementAsync(
  path: string,
  onChange: (type: RebindingFileChangeType) => void,
  onError: (error: Error) => void
): RebindingFileWatch {
  return createRebindingFileWatch(
    path,
    onChange,
    onError,
    { deferred: true, snapshot: null },
    onError
  )
}
