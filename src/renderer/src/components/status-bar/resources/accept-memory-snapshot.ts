import type { MemorySnapshot } from '../../../../../shared/diagnostics/process-stats-types'
import { useAppStore } from '../../../store/index'
import { STATUS_BAR_MEMORY_FUTURE_SKEW_MS } from '../../../../../shared/diagnostics/status-bar-memory-settings'

function isFromFuture(collectedAt: number, now: number): boolean {
  return collectedAt - now > STATUS_BAR_MEMORY_FUTURE_SKEW_MS
}

/**
 * Whether `incoming` should replace `current`. A stamp more than the skew ahead of the wall clock
 * means the clock went back since it was taken, so its age is unknown: such a snapshot never replaces
 * one that isn't (a delayed answer from before the step can't undo a recovered store), and any
 * snapshot that isn't replaces it. Otherwise only a strictly newer stamp wins.
 */
function replaces(incoming: MemorySnapshot, current: MemorySnapshot, now: number): boolean {
  const incomingFuture = isFromFuture(incoming.collectedAt, now)
  const currentFuture = isFromFuture(current.collectedAt, now)
  if (incomingFuture !== currentFuture) {
    return currentFuture
  }
  return incoming.collectedAt > current.collectedAt
}

/**
 * Writes a snapshot only if it replaces the one shown (see `replaces`), so a late or repeated answer
 * never rolls back or rewrites the panel and status bar. `alsoSet` rides along in the same update.
 */
export function acceptMemorySnapshot(
  snapshot: MemorySnapshot,
  alsoSet: { memorySnapshotError?: string | null } = {}
): boolean {
  const current = useAppStore.getState().memorySnapshot
  const newer =
    current !== snapshot && (current === null || replaces(snapshot, current, Date.now()))
  if (newer) {
    useAppStore.setState({ ...alsoSet, memorySnapshot: snapshot })
  } else if (Object.keys(alsoSet).length > 0) {
    useAppStore.setState(alsoSet)
  }
  return newer
}
