import type { MemorySnapshot } from '../../../../../shared/diagnostics/process-stats-types'
import { isResourceViewInactive } from '../../../../../shared/diagnostics/resource-view-admission'

export type MemorySnapshotLoadState = 'loading' | 'ready' | 'unavailable'

export type MemorySnapshotUpdate = {
  snapshot: MemorySnapshot | null
  error: string | null
  loadState: MemorySnapshotLoadState
}

export type MemorySnapshotController = {
  activate: () => void
  deactivate: () => void
  refresh: () => Promise<void>
  retry: () => Promise<void>
  getLoadState: () => MemorySnapshotLoadState
}

export function createMemorySnapshotController({
  fetchSnapshot,
  onUpdate
}: {
  fetchSnapshot: () => Promise<MemorySnapshot | null>
  onUpdate: (update: MemorySnapshotUpdate) => void
}): MemorySnapshotController {
  let active = false
  let epoch = 0
  let inFlight: { epoch: number; promise: Promise<void> } | null = null
  let retrying = false
  let loadState: MemorySnapshotLoadState = 'loading'

  const refresh = async (): Promise<void> => {
    if (!active) {
      return
    }
    const requestEpoch = epoch
    if (inFlight) {
      const dispatched = inFlight
      await dispatched.promise
      if (
        !active ||
        epoch !== requestEpoch ||
        dispatched.epoch === requestEpoch ||
        inFlight?.epoch === requestEpoch
      ) {
        return
      }
    }
    const request = fetchSnapshot()
      .then((snapshot) => {
        if (active && epoch === requestEpoch) {
          loadState = snapshot === null ? 'unavailable' : 'ready'
          onUpdate({ snapshot, error: null, loadState })
        }
      })
      .catch((error: unknown) => {
        if (active && epoch === requestEpoch && !isResourceViewInactive(error)) {
          loadState = 'unavailable'
          onUpdate({ snapshot: null, error: String(error), loadState })
        }
      })
    inFlight = { epoch: requestEpoch, promise: request }
    await request
    if (inFlight?.promise === request) {
      inFlight = null
    }
  }

  const retry = async (): Promise<void> => {
    if (!active || retrying) {
      return
    }
    const retryEpoch = epoch
    retrying = true
    loadState = 'loading'
    onUpdate({ snapshot: null, error: null, loadState })
    try {
      await refresh()
    } finally {
      if (epoch === retryEpoch) {
        retrying = false
      }
    }
  }

  return {
    activate: () => {
      active = true
      epoch++
      retrying = false
      if (loadState === 'unavailable') {
        loadState = 'loading'
        onUpdate({ snapshot: null, error: null, loadState })
      }
    },
    deactivate: () => {
      active = false
      epoch++
      retrying = false
    },
    refresh,
    retry,
    getLoadState: () => loadState
  }
}
