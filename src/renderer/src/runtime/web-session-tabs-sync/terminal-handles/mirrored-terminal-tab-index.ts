import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { sessionTabsFreshnessKey } from '../state'
import { isTerminalSurfaceTab } from '../tab-projection/terminal-surfaces'
import { isWebSessionTabsWorktreeRemovalFrame } from '../tracking/session-tabs-inventory-absence'

type WorktreeTerminalTabs = {
  environmentId: string
  /** Local ids of every terminal tab the latest snapshot published, ready or not. */
  tabIds: ReadonlySet<string>
}

const terminalTabsByWorktree = new Map<string, WorktreeTerminalTabs>()

const NO_TAB_IDS: ReadonlySet<string> = new Set()

/** Records one snapshot's terminal tabs and returns the tab ids the previous one published. */
export function indexMirroredTerminalTabs(
  environmentId: string,
  snapshot: RuntimeMobileSessionTabsResult
): ReadonlySet<string> {
  const key = sessionTabsFreshnessKey(environmentId, snapshot.worktree)
  const previousTabIds = terminalTabsByWorktree.get(key)?.tabIds ?? NO_TAB_IDS
  if (isWebSessionTabsWorktreeRemovalFrame(snapshot)) {
    terminalTabsByWorktree.delete(key)
    return previousTabIds
  }
  const tabIds = new Set<string>()
  for (const tab of snapshot.tabs) {
    if (isTerminalSurfaceTab(tab)) {
      tabIds.add(toWebTerminalSurfaceTabId(tab.parentTabId))
    }
  }
  terminalTabsByWorktree.set(key, { environmentId, tabIds })
  return previousTabIds
}

export function forgetMirroredTerminalTabs(environmentId: string, worktreeId?: string): void {
  if (worktreeId !== undefined) {
    terminalTabsByWorktree.delete(sessionTabsFreshnessKey(environmentId, worktreeId))
    return
  }
  for (const [key, entry] of terminalTabsByWorktree) {
    if (entry.environmentId === environmentId) {
      terminalTabsByWorktree.delete(key)
    }
  }
}

export function resetMirroredTerminalTabsForTests(): void {
  terminalTabsByWorktree.clear()
}
