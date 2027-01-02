import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { selectWorkspaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStore } from '@/store/index'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'

/** Only what the drag itself left the focus on: a field or dialog the user moved to keeps it. */
function isFocusLeftByDrag(terminalTabId: string): boolean {
  const active = document.activeElement
  return (
    active === null ||
    active === document.body ||
    active.matches(
      `[data-tab-id], [data-terminal-tab-id="${CSS.escape(terminalTabId)}"] .xterm-helper-textarea`
    )
  )
}

/** Pressing a tab takes the keyboard from the terminal, and a drag ends without activating a tab. */
export function returnFocusAfterTabDrag(worktreeId: string): void {
  const state = useAppStore.getState()
  const tab = state.getActiveTab(worktreeId)
  if (tab?.contentType !== 'terminal') {
    return
  }
  const activeLeafId = state.terminalLayoutsByTabId[tab.entityId]?.activeLeafId
  focusTerminalTabSurface(tab.entityId, activeLeafId, {
    refreshImeContext: true,
    shouldFocus: () => {
      const now = useAppStore.getState()
      return (
        (isFloatingWorkspaceId(worktreeId) || selectWorkspaceShown(now, worktreeId)) &&
        now.getActiveTab(worktreeId)?.id === tab.id &&
        // The press that ended the drag may have picked another split.
        now.terminalLayoutsByTabId[tab.entityId]?.activeLeafId === activeLeafId &&
        isFocusLeftByDrag(tab.entityId)
      )
    }
  })
}
