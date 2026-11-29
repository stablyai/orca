import type { MemorySnapshot } from '../../shared/diagnostics/process-stats-types'
import { collectMemorySnapshot, type MemorySnapshotStore } from './collector'

export function collectResourceMemorySnapshot(
  store: MemorySnapshotStore
): Promise<MemorySnapshot | null> {
  // Replace the previous snapshot with the panel's existing unavailable state.
  return collectMemorySnapshot(store).catch(() => null)
}
