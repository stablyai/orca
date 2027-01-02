import type { AppState } from '@/store/types'
import { runAsAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import {
  captureWorkspaceSelection,
  isWorkspaceSelected,
  restoreWorkspaceSelection
} from '@/lib/workspace/ownership/active-workspace-host'

/** Per workspace, the state just before unsaved-file prompts first switched files in it. */
export type StateBeforeClosePrompts = Map<string, AppState>

export function restoreViewBeforeClosePrompts(
  state: AppState,
  stateBefore: StateBeforeClosePrompts
): void {
  for (const [workspaceId, before] of stateBefore) {
    const fileId = before.activeFileIdByWorktree[workspaceId]
    if (fileId) {
      state.setActiveFile(fileId, workspaceId, { preservePreview: true, recordFocus: false })
    }
    const focusedGroupId = before.activeGroupIdByWorktree[workspaceId]
    const groups = before.groupsByWorktree[workspaceId] ?? []
    // The focused group goes last: activating a tab focuses its group.
    for (const group of [
      ...groups.filter((candidate) => candidate.id !== focusedGroupId),
      ...groups.filter((candidate) => candidate.id === focusedGroupId)
    ]) {
      if (group.activeTabId) {
        state.activateTab(group.activeTabId, {
          worktreeId: workspaceId,
          preservePreview: true,
          recordFocus: false
        })
      } else if (group.id === focusedGroupId) {
        state.focusGroup(workspaceId, group.id)
      }
    }
    const tabType = before.activeTabTypeByWorktree[workspaceId]
    if (tabType) {
      state.setActiveTabType(tabType, workspaceId)
    }
  }
  const beforeFirstPrompt = stateBefore.values().next().value
  if (!beforeFirstPrompt) {
    return
  }
  const selection = captureWorkspaceSelection(beforeFirstPrompt)
  // Selecting a workspace again would respawn its dead terminals.
  if (!isWorkspaceSelected(state, selection)) {
    runAsAutomaticWorkspaceOpen(() => restoreWorkspaceSelection(state, selection))
  }
}
