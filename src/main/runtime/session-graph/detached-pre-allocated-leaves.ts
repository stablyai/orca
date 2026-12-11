import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'

/** A graph without a remembered leaf's terminal keeps that leaf while its handle lives;
 *  a terminal the graph shows again, or whose handle is gone, is forgotten. */
export function keepDetachedPreAllocatedLeaves(
  detached: Map<string, RuntimeLeafRecord>,
  next: { leaves: Map<string, RuntimeLeafRecord>; ptyIds: Set<string> },
  handleLives: (ptyId: string) => boolean,
  leafKey: (leaf: RuntimeLeafRecord) => string
): void {
  for (const [ptyId, leaf] of detached) {
    if (next.ptyIds.has(ptyId) || !handleLives(ptyId)) {
      detached.delete(ptyId)
      continue
    }
    next.leaves.set(leafKey(leaf), leaf)
    next.ptyIds.add(ptyId)
  }
}
