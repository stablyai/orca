import type { MemorySnapshot } from '../../../../../shared/diagnostics/process-stats-types'

// Host answered the memory request with no snapshot (e.g. web); the IPC path itself is healthy.
export const MEMORY_SNAPSHOT_UNAVAILABLE_ERROR = 'memory_snapshot_unavailable'

export function getResourceSessionsErrorState({
  sessionsError,
  memorySnapshotError,
  snapshot
}: {
  sessionsError: boolean
  memorySnapshotError: string | null
  snapshot: MemorySnapshot | null
}): { daemonUnreachable: boolean; sessionsOnlyError: boolean } {
  const memoryResponded =
    memorySnapshotError === null || memorySnapshotError === MEMORY_SNAPSHOT_UNAVAILABLE_ERROR
  return {
    // Why: null error means "succeeded" OR "never fetched"; a sessions failure before any snapshot still counts as daemon-unreachable.
    daemonUnreachable:
      sessionsError &&
      memorySnapshotError !== MEMORY_SNAPSHOT_UNAVAILABLE_ERROR &&
      (memorySnapshotError !== null || snapshot === null),
    // Why: sessions IPC can fail while snapshot IPC works; flag it so the empty session list isn't mistaken for healthy.
    sessionsOnlyError: sessionsError && memoryResponded
  }
}
