import type { RuntimeLeafRecord } from './runtime-terminal-state-records'

/** Per-keystroke output finds its panes by PTY, so redraw cost does not scale with all open terminals. */
export function indexLeavesByPty(
  leaves: Iterable<RuntimeLeafRecord>
): Map<string, readonly RuntimeLeafRecord[]> {
  const index = new Map<string, RuntimeLeafRecord[]>()
  for (const leaf of leaves) {
    if (!leaf.ptyId) {
      continue
    }
    const sharing = index.get(leaf.ptyId)
    if (sharing) {
      sharing.push(leaf)
    } else {
      index.set(leaf.ptyId, [leaf])
    }
  }
  return index
}
