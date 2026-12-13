import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { deriveFleetTarget, joinedFleetHostIds, type FleetInspection } from './fleet-update-target'

export type FleetInspectionSlice = {
  /** Kept by setUpdateStatus through reduceFleetTargetLatch. */
  fleetTargetLatch: string | null
  /** This app's version, read once; null until the first read lands. */
  runningAppVersion: string | null
  /** The latest trigger's inspection, kept until a check that ran covers it. */
  pendingFleetInspection: FleetInspection | null
  /** Written only after a check ran, never on a busy early return. */
  lastInspectedFleetKey: FleetInspection | null
  /** Status-only inspection of the verified servers against the fleet target, once per target and host set. */
  requestFleetInspection: (hostSetKey: string) => Promise<void>
}

type Set = Parameters<StateCreator<AppState, [], [], FleetInspectionSlice>>[0]

async function readRunningAppVersion(get: () => AppState, set: Set): Promise<string> {
  const known = get().runningAppVersion
  if (known !== null) {
    return known
  }
  const version = await window.api.updater.getVersion()
  set({ runningAppVersion: version })
  return version
}

/** What every server inspection compares against, so no caller resets rows behind the offer to current. */
export async function readFleetTarget(get: () => AppState, set: Set): Promise<string> {
  const running = await readRunningAppVersion(get, set)
  return deriveFleetTarget(get().updateStatus, get().fleetTargetLatch, running) ?? running
}

/** After a check that ran: the inspection it covered is done, and a newer trigger stays pending. */
export function settleFleetInspection(
  state: AppState,
  covered: FleetInspection | null,
  target: string | null
): Partial<FleetInspectionSlice> {
  if (!covered || !target) {
    return {}
  }
  const pending = state.pendingFleetInspection
  return {
    lastInspectedFleetKey: { target, hostSetKey: covered.hostSetKey },
    pendingFleetInspection: pending === covered ? null : pending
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
    if (isPairedWebClientWindow() || hostSetKey === '') {
      return
    }
    const target = await readFleetTarget(get, set).catch(() => null)
    const state = get()
    const last = state.lastInspectedFleetKey
    if (!target || (last?.target === target && last.hostSetKey === hostSetKey)) {
      return
    }
    const next = { target, hostSetKey }
    set({ pendingFleetInspection: next })
    if (state.remoteServerUpdatesChecking || state.remoteServerUpdatesRunning) {
      // The owed re-check reads the newest pending inspection once the busy work settles.
      set({ remoteServerUpdatesRecheckOwed: true })
      return
    }
    const joined = joinedFleetHostIds(last, next)
    if (joined?.length === 0) {
      set({ pendingFleetInspection: null, lastInspectedFleetKey: next })
      return
    }
    await state.refreshRemoteServerUpdates(undefined, joined ?? undefined).catch(() => {})
  }
})
