import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import {
  deriveFleetTarget,
  joinedFleetHostIds,
  sameFleetInspection,
  type FleetInspection
} from './fleet-update-target'

export type FleetInspectionSlice = {
  /** Kept by setUpdateStatus through reduceFleetTargetLatch. */
  fleetTargetLatch: string | null
  /** This app's version, read once; null until the first read lands. */
  runningAppVersion: string | null
  /** A trigger queued behind busy work; drained when that work settles. */
  pendingFleetInspection: FleetInspection | null
  /** The inspection being read; it stands for coverage until it settles. */
  activeFleetInspection: FleetInspection | null
  /** What a finished check covered; never written on a busy early return. */
  lastInspectedFleetKey: FleetInspection | null
  /** Status-only reads of verified servers against the fleet target, once per target and host set. */
  requestFleetInspection: (hostSetKey: string) => Promise<void>
}

type Set = Parameters<StateCreator<AppState, [], [], FleetInspectionSlice>>[0]

// Keyed by the store's getter, so concurrent triggers at launch share one version read.
const versionReads = new WeakMap<() => AppState, Promise<string>>()

function readRunningAppVersion(get: () => AppState, set: Set): Promise<string> {
  const known = get().runningAppVersion
  if (known !== null) {
    return Promise.resolve(known)
  }
  let read = versionReads.get(get)
  if (!read) {
    read = window.api.updater
      .getVersion()
      .then((version) => {
        set({ runningAppVersion: version })
        return version
      })
      .finally(() => versionReads.delete(get))
    versionReads.set(get, read)
  }
  return read
}

/** What every server inspection compares against, so no caller resets rows behind the offer to current. */
export async function readFleetTarget(get: () => AppState, set: Set): Promise<string> {
  const running = await readRunningAppVersion(get, set)
  return deriveFleetTarget(get().updateStatus, get().fleetTargetLatch, running) ?? running
}

/**
 * After a fleet read: credit its coverage only if it completed at its own target and is still the
 * active read (an emptied host set drops it). A failed read is consumed, not re-queued; the next
 * edge retries it.
 */
export function settleFleetInspection(
  state: AppState,
  active: FleetInspection | null,
  target: string | null,
  completed: boolean
): Partial<FleetInspectionSlice> {
  if (!active) {
    return {}
  }
  const covered = completed && state.activeFleetInspection === active && target === active.target
  return { activeFleetInspection: null, ...(covered ? { lastInspectedFleetKey: active } : {}) }
}

export const createFleetInspectionSlice: StateCreator<AppState, [], [], FleetInspectionSlice> = (
  set,
  get
) => ({
  fleetTargetLatch: null,
  runningAppVersion: null,
  pendingFleetInspection: null,
  activeFleetInspection: null,
  lastInspectedFleetKey: null,

  requestFleetInspection: async (hostSetKey) => {
    if (isPairedWebClientWindow()) {
      return
    }
    if (hostSetKey === '') {
      // Forgets coverage and any read in flight, so a server that returns is read again.
      set({
        pendingFleetInspection: null,
        activeFleetInspection: null,
        lastInspectedFleetKey: null
      })
      return
    }
    const target = await readFleetTarget(get, set).catch(() => null)
    if (!target) {
      return
    }
    const next = { target, hostSetKey }
    const state = get()
    if (sameFleetInspection(state.activeFleetInspection ?? state.lastInspectedFleetKey, next)) {
      set({ pendingFleetInspection: null })
      return
    }
    // Busy work drains the queued trigger when it settles, against what was covered by then.
    if (state.remoteServerUpdatesChecking || state.remoteServerUpdatesRunning) {
      set({ pendingFleetInspection: next })
      return
    }
    const ids = joinedFleetHostIds(state.lastInspectedFleetKey, next) ?? hostSetKey.split('\n')
    if (ids.length === 0) {
      set({ pendingFleetInspection: null, lastInspectedFleetKey: next })
      return
    }
    set({ pendingFleetInspection: null, activeFleetInspection: next })
    await state.refreshRemoteServerUpdates(undefined, ids).catch(() => {})
  }
})
