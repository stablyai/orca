import type { MemorySnapshot } from '../../shared/diagnostics/process-stats-types'
import {
  collectSharedSnapshot,
  isMemorySnapshotInFlight,
  lastAcceptedMemorySnapshot,
  type MemorySnapshotStore
} from './collector'
import { readSystemMemoryLevel, type SystemMemoryLevel } from './system-memory-pressure'
import { hasResourceViewLease } from './resource-view-leases'

/**
 * The floor between sweeps the status bar starts, process-wide: one per minute, and one per
 * 5 minutes on Windows, where a sweep starts PowerShell. A snapshot newer than this answers instead.
 */
export function statusBarRefreshMinAgeMs(platform: NodeJS.Platform = process.platform): number {
  return platform === 'win32' ? 5 * 60_000 : 60_000
}

/** Consecutive failed status bar sweeps double the floor, up to 16 times. */
const MAX_BACKOFF_FACTOR = 16

export const STATUS_BAR_REFRESH_SKIPPED = 'status_bar_refresh_skipped'

export type StatusBarRefreshDeps = {
  /** Monotonic milliseconds (performance.now): wall clock steps never move a deadline or the cache floor. */
  now: () => number
  platform: NodeJS.Platform
  /** Unknown or unreadable counts as no pressure, as everywhere else that reads it. */
  memoryLevel: () => SystemMemoryLevel
  /** The newest sweep and the monotonic time it was accepted. */
  lastAccepted: () => { snapshot: MemorySnapshot; at: number } | null
  inFlight: () => boolean
  /** A Resources view is showing somewhere: the panel owns sampling and the status bar starts nothing. */
  panelActive: () => boolean
  /** The panel's own sweep, adding no history point unless a recording caller joins it. */
  sweep: (store: MemorySnapshotStore) => Promise<MemorySnapshot>
}

export const statusBarRefreshDefaults: StatusBarRefreshDeps = {
  now: () => performance.now(),
  platform: process.platform,
  memoryLevel: () => readSystemMemoryLevel(),
  lastAccepted: lastAcceptedMemorySnapshot,
  inFlight: isMemorySnapshotInFlight,
  panelActive: hasResourceViewLease,
  sweep: (store) => collectSharedSnapshot(store, false)
}

// Reserved before a status bar sweep starts and kept through its failure, across every window.
let nextStartAt = Number.NEGATIVE_INFINITY
let failures = 0

function skipped(): Promise<MemorySnapshot> {
  return Promise.reject(new Error(STATUS_BAR_REFRESH_SKIPPED))
}

/**
 * The status bar has no collector of its own; it refreshes through the panel's sweep. Every answer,
 * cached, joined or new, needs a sender that is eligible now (focused, shown, not minimized) and
 * again once any wait ends; otherwise it is skipped, never an error for the panel. A new sweep needs
 * the process-wide start slot and no OS memory pressure. A failed sweep rejects.
 */
export async function refreshMemorySnapshotForStatusBar(
  store: MemorySnapshotStore,
  senderEligible: () => boolean,
  deps: StatusBarRefreshDeps = statusBarRefreshDefaults
): Promise<MemorySnapshot> {
  if (!senderEligible()) {
    return skipped()
  }
  const floor = statusBarRefreshMinAgeMs(deps.platform)
  const accepted = deps.lastAccepted()
  const last = accepted?.snapshot ?? null
  const now = deps.now()
  let result: MemorySnapshot
  // Only a complete sweep stands in for a new one; a partial one would leave the figure blank for the floor.
  if (accepted && last && last.app.complete === true && now - accepted.at < floor) {
    result = last
  } else if (deps.inFlight()) {
    result = await deps.sweep(store)
  } else if (now < nextStartAt || deps.panelActive() || deps.memoryLevel() !== 'none') {
    if (!last) {
      return skipped()
    }
    result = last
  } else {
    nextStartAt = now + floor * Math.min(2 ** failures, MAX_BACKOFF_FACTOR)
    let succeeded = false
    try {
      result = await deps.sweep(store)
      // An incomplete sweep is answered (the status bar hides it) but does not end the backoff.
      succeeded = result.app.complete === true
    } finally {
      failures = succeeded ? 0 : failures + 1
      if (!succeeded) {
        nextStartAt = now + floor * Math.min(2 ** failures, MAX_BACKOFF_FACTOR)
      }
    }
  }
  // A window that lost focus while waiting gets nothing; main keeps the sweep for the next asker.
  return senderEligible() ? result : skipped()
}

export function resetStatusBarRefreshForTest(): void {
  nextStartAt = Number.NEGATIVE_INFINITY
  failures = 0
}
