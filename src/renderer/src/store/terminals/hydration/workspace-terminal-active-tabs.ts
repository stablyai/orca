import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'

/** Restore per-worktree active tab; validate ids when the map exists, else derive for legacy sessions. */
export function restoreActiveTabIdByWorktree({
  session,
  validWorktreeIds,
  validTabIds,
  canonicalTabIdBySubsumedTabId,
  tabsByWorktree,
  activeWorktreeId,
  activeTabId
}: {
  session: Pick<WorkspaceSessionState, 'activeTabIdByWorktree'>
  validWorktreeIds: ReadonlySet<string>
  validTabIds: ReadonlySet<string>
  canonicalTabIdBySubsumedTabId: ReadonlyMap<string, string>
  tabsByWorktree: Readonly<Record<string, TerminalTab[]>>
  /** The restored active workspace and terminal, already validated. */
  activeWorktreeId: string | null
  activeTabId: string | null
}): Record<string, string | null> {
  const activeTabIdByWorktree: Record<string, string | null> = {}
  if (session.activeTabIdByWorktree) {
    const activeByWorktree = session.activeTabIdByWorktree
    for (const wId of validWorktreeIds) {
      if (!Object.hasOwn(activeByWorktree, wId)) {
        continue
      }
      const tabId = activeByWorktree[wId]
      if (!tabId) {
        continue
      }
      // Follow subsumed rows to the canonical twin holding their PTY so workspace focus survives.
      const restored = validTabIds.has(tabId) ? tabId : canonicalTabIdBySubsumedTabId.get(tabId)
      if (restored && validTabIds.has(restored)) {
        activeTabIdByWorktree[wId] = restored
      }
    }
  } else {
    // Legacy sessions: best-effort derivation
    if (activeWorktreeId && activeTabId) {
      activeTabIdByWorktree[activeWorktreeId] = activeTabId
    }
    for (const [wId, tabs] of Object.entries(tabsByWorktree)) {
      if (!activeTabIdByWorktree[wId] && tabs.length > 0) {
        activeTabIdByWorktree[wId] = tabs[0].id
      }
    }
  }
  return activeTabIdByWorktree
}
