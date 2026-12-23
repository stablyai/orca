import type { RuntimeSyncedTab } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'

export function visibleGraphChangedWorktrees(
  previousTabs: ReadonlyMap<string, RuntimeSyncedTab>,
  previousLeaves: ReadonlyMap<string, RuntimeLeafRecord>,
  tabs: ReadonlyMap<string, RuntimeSyncedTab>,
  leaves: ReadonlyMap<string, RuntimeLeafRecord>
): Set<string> {
  const changed = new Set<string>()
  if (previousTabs !== tabs) {
    let matchedPrevTabs = 0
    for (const [tabId, tab] of tabs) {
      const prev = previousTabs.get(tabId)
      if (!prev) {
        changed.add(tab.worktreeId)
      } else {
        matchedPrevTabs += 1
        if (prev !== tab && prev.title !== tab.title) {
          changed.add(tab.worktreeId)
        }
      }
    }
    if (matchedPrevTabs < previousTabs.size) {
      for (const [tabId, tab] of previousTabs) {
        if (!tabs.has(tabId)) {
          changed.add(tab.worktreeId)
        }
      }
    }
  }
  if (previousLeaves !== leaves) {
    let matchedPrevLeaves = 0
    for (const [leafKey, leaf] of leaves) {
      const prev = previousLeaves.get(leafKey)
      if (!prev) {
        changed.add(leaf.worktreeId)
      } else {
        matchedPrevLeaves += 1
        if (
          prev !== leaf &&
          (prev.ptyId !== leaf.ptyId ||
            prev.connected !== leaf.connected ||
            prev.paneTitle !== leaf.paneTitle ||
            prev.paneTitleAuthoritativeRevision !== leaf.paneTitleAuthoritativeRevision)
        ) {
          changed.add(leaf.worktreeId)
        }
      }
    }
    if (matchedPrevLeaves < previousLeaves.size) {
      for (const [leafKey, leaf] of previousLeaves) {
        if (!leaves.has(leafKey)) {
          changed.add(leaf.worktreeId)
        }
      }
    }
  }
  return changed
}
