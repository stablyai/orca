import type { MemorySnapshot } from '../../../../../shared/diagnostics/process-stats-types'
import { useAppStore } from '../../../store/index'

/**
 * Writes a snapshot only if it is strictly newer than the one shown, so a late or repeated answer never
 * rolls back or rewrites the panel and status bar. `alsoSet` rides along in the same store update either way.
 */
export function acceptMemorySnapshot(
  snapshot: MemorySnapshot,
  alsoSet: { memorySnapshotError?: string | null } = {}
): boolean {
  const current = useAppStore.getState().memorySnapshot
  const newer =
    current !== snapshot && (current === null || snapshot.collectedAt > current.collectedAt)
  if (newer) {
    useAppStore.setState({ ...alsoSet, memorySnapshot: snapshot })
  } else if (Object.keys(alsoSet).length > 0) {
    useAppStore.setState(alsoSet)
  }
  return newer
}
