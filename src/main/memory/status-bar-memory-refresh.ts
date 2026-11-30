import type { MemorySnapshot } from '../../shared/diagnostics/process-stats-types'
import {
  collectSharedSnapshot,
  isMemorySnapshotInFlight,
  lastAcceptedMemorySnapshot,
  type MemorySnapshotStore
} from './collector'
import { readSystemMemoryLevel, type SystemMemoryLevel } from './system-memory-pressure'

/** A sweep newer than this answers a status bar refresh. Windows sweeps start PowerShell, so 5 minutes there. */
export function statusBarRefreshMinAgeMs(platform: NodeJS.Platform = process.platform): number {
  return platform === 'win32' ? 5 * 60_000 : 60_000
}

export const STATUS_BAR_REFRESH_SKIPPED = 'status_bar_refresh_skipped'

export type StatusBarRefreshDeps = {
  now: () => number
  platform: NodeJS.Platform
  memoryLevel: () => SystemMemoryLevel
  lastAccepted: () => MemorySnapshot | null
  inFlight: () => boolean
  /** The panel's own sweep, adding no history point. */
  sweep: (store: MemorySnapshotStore) => Promise<MemorySnapshot>
}

const defaultDeps: StatusBarRefreshDeps = {
  now: Date.now,
  platform: process.platform,
  memoryLevel: () => readSystemMemoryLevel(),
  lastAccepted: lastAcceptedMemorySnapshot,
  inFlight: isMemorySnapshotInFlight,
  sweep: (store) => collectSharedSnapshot(store, false)
}

/**
 * The status bar has no collector of its own: it refreshes through the panel's sweep. A recent
 * snapshot from any caller answers; a sweep in flight is joined; a new sweep starts only for an
 * active window and never while the OS reports memory pressure. A failed sweep rejects.
 */
export function refreshMemorySnapshotForStatusBar(
  store: MemorySnapshotStore,
  senderActive: boolean,
  deps: StatusBarRefreshDeps = defaultDeps
): Promise<MemorySnapshot> {
  const last = deps.lastAccepted()
  if (last && deps.now() - last.collectedAt < statusBarRefreshMinAgeMs(deps.platform)) {
    return Promise.resolve(last)
  }
  if (deps.inFlight()) {
    return deps.sweep(store)
  }
  if (!senderActive || deps.memoryLevel() !== 'none') {
    return last ? Promise.resolve(last) : Promise.reject(new Error(STATUS_BAR_REFRESH_SKIPPED))
  }
  return deps.sweep(store)
}
