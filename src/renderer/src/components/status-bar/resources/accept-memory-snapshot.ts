import type { MemorySnapshot } from '../../../../../shared/diagnostics/process-stats-types'
import { useAppStore } from '../../../store/index'
import { STATUS_BAR_MEMORY_FUTURE_SKEW_MS } from '../../../../../shared/diagnostics/status-bar-memory-settings'

function isFromFuture(collectedAt: number, now: number): boolean {
  return collectedAt - now > STATUS_BAR_MEMORY_FUTURE_SKEW_MS
}

/**
 * Writes a snapshot only if it is strictly newer than the one shown, so a late or repeated answer never
 * rolls back or rewrites the panel and status bar. After the wall clock goes back, the one shown is
 * stamped in the future; a snapshot that isn't replaces it, while a delayed answer from before the
 * step (also in the future, and not newer) still can't. `alsoSet` rides along in the same update.
 */
export function acceptMemorySnapshot(
  snapshot: MemorySnapshot,
  alsoSet: { memorySnapshotError?: string | null } = {}
): boolean {
  const current = useAppStore.getState().memorySnapshot
  const now = Date.now()
  const newer =
    current !== snapshot &&
    (current === null ||
      snapshot.collectedAt > current.collectedAt ||
      (isFromFuture(current.collectedAt, now) && !isFromFuture(snapshot.collectedAt, now)))
  if (newer) {
    useAppStore.setState({ ...alsoSet, memorySnapshot: snapshot })
  } else if (Object.keys(alsoSet).length > 0) {
    useAppStore.setState(alsoSet)
  }
  return newer
}
