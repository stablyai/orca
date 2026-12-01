import { useCallback, useEffect, useRef } from 'react'
import { useAppStore } from '../../../store/index'
import { acceptMemorySnapshot } from './accept-memory-snapshot'
import { isResourceViewInactive } from '../../../../../shared/diagnostics/resource-view-admission'
import { acquireResourceViewLease, callResourceViewLease } from './resource-view-lease-acquisition'

// One renderer, one counter: each lease call is newer than every earlier one from this document.
let leaseSequence = 0

export function useResourceMemorySnapshot(active: boolean): () => Promise<void> {
  const lifetime = useRef<{
    active: boolean
    epoch: number
    /** The epoch whose lease main confirmed; no fresh sample starts for any other. */
    confirmedEpoch: number
    inFlight: { epoch: number; promise: Promise<void> } | null
  }>({
    active: false,
    epoch: 0,
    confirmedEpoch: -1,
    inFlight: null
  })
  const refresh = useCallback(async (): Promise<void> => {
    const current = lifetime.current
    // Covers the first sample, every timer tick and manual refresh: pending, rejected or lost
    // acquisition keeps showing the stored snapshot (or none) and starts nothing.
    if (!current.active || current.confirmedEpoch !== current.epoch) {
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
    // The panel samples only once main confirms this opening's lease.
    const epoch = current.epoch
    const cancelAcquisition = acquireResourceViewLease(
      () => {
        if (current.active && current.epoch === epoch) {
          current.confirmedEpoch = epoch
          void refresh()
        }
      },
      () => ++leaseSequence
    )
    const timer = window.setInterval(() => {
      void refresh()
    }, 2_000)
    return () => {
      current.active = false
      current.epoch++
      cancelAcquisition()
      window.clearInterval(timer)
      void callResourceViewLease(false, ++leaseSequence).catch(() => {})
    }
  }, [active, refresh])
  return refresh
}
