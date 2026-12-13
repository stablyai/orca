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
  /** The latest trigger's inspection, queued or being read, until a check covers it. */
  pendingFleetInspection: FleetInspection | null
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

/** After a check: record what it covered, keeping a newer trigger queued. */
export function settleFleetInspection(
  state: AppState,
  covered: FleetInspection | null,
  target: string | null
): Partial<FleetInspectionSlice> {
  const pending = state.pendingFleetInspection
  // No pending trigger means the verified set emptied mid-read; a moved target means the
  // pending trigger still has to read at the new one.
  if (!covered || !pending || target !== covered.target) {
    return {}
  }
  return {
    lastInspectedFleetKey: covered,
    pendingFleetInspection: sameFleetInspection(pending, covered) ? null : pending
  }
}

export const createFleetInspectionSlice: StateCreator<AppState, [], [], FleetInspectionSlice> = (
  set,
  get
) => ({
  fleetTargetLatch: null,
  runningAppVersion: null,
  pendingFleetInspection: null,
  lastInspectedFleetKey: null,

  requestFleetInspection: async (hostSetKey) => {
    if (isPairedWebClientWindow()) {
      return
    }
    if (hostSetKey === '') {
      // With no verified server left, one that returns is read again, even at the same target.
      set({ pendingFleetInspection: null, lastInspectedFleetKey: null })
      return
    }
    const target = await readFleetTarget(get, set).catch(() => null)
    if (!target) {
      return
    }
    const next = { target, hostSetKey }
    const state = get()
    const last = state.lastInspectedFleetKey
    if (sameFleetInspection(last, next)) {
      set({ pendingFleetInspection: null })
      return
    }
    if (sameFleetInspection(state.pendingFleetInspection, next)) {
      return
    }
    set({ pendingFleetInspection: next })
    // Busy work drains the queued trigger when it settles, against what was covered by then.
    if (state.remoteServerUpdatesChecking || state.remoteServerUpdatesRunning) {
      return
    }
    const ids = joinedFleetHostIds(last, next) ?? hostSetKey.split('\n')
    if (ids.length === 0) {
      set({ pendingFleetInspection: null, lastInspectedFleetKey: next })
      return
    }
    await state.refreshRemoteServerUpdates(undefined, ids).catch(() => {})
  }
})
