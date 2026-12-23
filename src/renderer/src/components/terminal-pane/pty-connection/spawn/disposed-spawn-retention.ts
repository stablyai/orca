import type { AppState } from '@/store/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import '../../layout/terminal-layout-leaf-traversal'
import { collectLayoutLeafIdsInOrder } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { hasWorktreeTeardownStarted } from '@/store/slices/worktrees/teardown/worktree-delete-state-types'

// Main can give a remounted pane the same PTY, so disposal alone does not make it ownerless.
export function shouldRetainDisposedPaneSpawn(
  state: Pick<AppState, 'tabsByWorktree' | 'terminalLayoutsByTabId' | 'deleteStateByWorktreeId'>,
  worktreeId: string,
  tabId: string,
  leafId: string,
  executionHostId?: ExecutionHostId
): boolean {
  if (hasWorktreeTeardownStarted(state.deleteStateByWorktreeId, worktreeId, executionHostId)) {
    return false
  }
  const tabPresent = Object.values(state.tabsByWorktree).some((tabs) =>
    tabs.some((tab) => tab.id === tabId)
  )
  if (!tabPresent) {
    return false
  }
  // A new single-pane tab has no layout root until its first pane binds.
  const root = state.terminalLayoutsByTabId[tabId]?.root
  return !root || collectLayoutLeafIdsInOrder(root).includes(leafId)
}
