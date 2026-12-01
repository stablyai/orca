import { useCallback, useEffect, useRef } from 'react'
import { useAppStore } from '../../../store/index'
import { acceptMemorySnapshot } from './accept-memory-snapshot'
import { isResourceViewInactive } from '../../../../../shared/diagnostics/resource-view-admission'

// One renderer, one counter: each lease call is newer than every earlier one from this document.
let leaseSequence = 0

export function useResourceMemorySnapshot(active: boolean): () => Promise<void> {
  const lifetime = useRef<{
    active: boolean
    epoch: number
    inFlight: { epoch: number; promise: Promise<void> } | null
  }>({
    active: false,
    epoch: 0,
    inFlight: null
  })
  const refresh = useCallback(async (): Promise<void> => {
    const current = lifetime.current
    if (!current.active) {
      return
    }
    const epoch = current.epoch
    if (current.inFlight) {
      const dispatched = current.inFlight
      await dispatched.promise
      if (
        !current.active ||
        current.epoch !== epoch ||
        dispatched.epoch === epoch ||
        current.inFlight?.epoch === epoch
      ) {
        return
      }
    }
    const request = window.api.memory
      .getSnapshot({ resourceManagerView: true })
      .then((snapshot) => {
        if (current.active && current.epoch === epoch) {
          acceptMemorySnapshot(snapshot, { memorySnapshotError: null })
        }
      })
      .catch((error: unknown) => {
        if (current.active && current.epoch === epoch && !isResourceViewInactive(error)) {
          useAppStore.setState({ memorySnapshotError: String(error) })
        }
      })
    current.inFlight = { epoch, promise: request }
    await request
    if (current.inFlight?.promise === request) {
      current.inFlight = null
    }
  }, [])
  useEffect(() => {
    const current = lifetime.current
    current.active = active
    current.epoch++
    if (!active) {
      return
    }
    // The panel owns sampling once main accepts this lease, so its first sweep waits for that.
    const epoch = current.epoch
    void window.api.memory
      .setResourceViewActive(true, ++leaseSequence)
      .catch(() => {})
      .then(() => {
        if (current.active && current.epoch === epoch) {
          void refresh()
        }
      })
    const timer = window.setInterval(() => {
      void refresh()
    }, 2_000)
    return () => {
      current.active = false
      current.epoch++
      window.clearInterval(timer)
      void window.api.memory.setResourceViewActive(false, ++leaseSequence).catch(() => {})
    }
  }, [active, refresh])
  return refresh
}
