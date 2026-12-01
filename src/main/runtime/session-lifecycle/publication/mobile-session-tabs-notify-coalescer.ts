// Title spinners churn snapshots; coalesce to the newest version per workspace to avoid per-client serialization.
// Structural changes bypass coalescing and publish immediately.

import {
  createKeyedTrailingEdgeCoalescer,
  type KeyedTrailingEdgeCoalescer
} from '../../client/events/keyed-trailing-edge-coalescer'

// Keep title/status latency below file watching while allowing more coalescing than native chat.
const SESSION_TABS_FLUSH_MS = 50
const SESSION_TABS_MAX_WAIT_MS = 250
// Yield between timer-fired fanout slices so a full-fleet sync never stalls Electron main.
const SESSION_TABS_DRAIN_SLICE_SIZE = 32

/** emit must read the latest snapshot; clients already discard superseded snapshotVersions. */
export function createMobileSessionTabsNotifyCoalescer(
  emit: (worktreeId: string) => void
): KeyedTrailingEdgeCoalescer {
  const pendingSlice = new Set<string>()
  let sliceTimer: ReturnType<typeof setImmediate> | null = null
  let syncFlushDepth = 0

  const drainNextSlice = (): void => {
    sliceTimer = null
    let count = 0
    for (const worktreeId of pendingSlice) {
      pendingSlice.delete(worktreeId)
      emit(worktreeId)
      if (++count >= SESSION_TABS_DRAIN_SLICE_SIZE) {
        break
      }
    }
    if (pendingSlice.size > 0) {
      sliceTimer = setImmediate(drainNextSlice)
    }
  }

  const drainAllSync = (): void => {
    if (sliceTimer !== null) {
      clearImmediate(sliceTimer)
      sliceTimer = null
    }
    while (pendingSlice.size > 0) {
      const batch = [...pendingSlice]
      pendingSlice.clear()
      for (const worktreeId of batch) {
        emit(worktreeId)
      }
    }
  }

  const inner = createKeyedTrailingEdgeCoalescer(
    (worktreeId) => {
      if (syncFlushDepth > 0) {
        emit(worktreeId)
        return
      }
      pendingSlice.add(worktreeId)
      if (sliceTimer === null) {
        sliceTimer = setImmediate(drainNextSlice)
      }
    },
    {
      flushMs: SESSION_TABS_FLUSH_MS,
      maxWaitMs: SESSION_TABS_MAX_WAIT_MS
    }
  )

  return {
    schedule: (key) => inner.schedule(key),
    cancel: (key) => {
      pendingSlice.delete(key)
      inner.cancel(key)
    },
    flush: (key) => {
      syncFlushDepth++
      try {
        if (pendingSlice.delete(key)) {
          emit(key)
        }
        inner.flush(key)
      } finally {
        syncFlushDepth--
      }
    },
    flushAll: () => {
      syncFlushDepth++
      try {
        drainAllSync()
        inner.flushAll()
        drainAllSync()
      } finally {
        syncFlushDepth--
      }
    },
    dispose: () => {
      if (sliceTimer !== null) {
        clearImmediate(sliceTimer)
        sliceTimer = null
      }
      pendingSlice.clear()
      inner.dispose()
    }
  }
}
