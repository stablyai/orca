import { useAppStore } from '@/store'
import { makePendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation.test-fixture'

export function startCreation(creationId = 'c1'): void {
  useAppStore.setState((state) => ({
    activePendingCreationId: creationId,
    pendingWorktreeCreations: {
      ...state.pendingWorktreeCreations,
      [creationId]: makePendingWorktreeCreation({ creationId })
    }
  }))
}

export function linkUiState() {
  const s = useAppStore.getState()
  return {
    activeView: s.activeView,
    worktree: s.activeWorktreeId,
    workspace: s.activeWorkspaceKey,
    host: s.activeWorkspaceExecutionHostId,
    creation: s.activePendingCreationId,
    entries: s.pendingWorktreeCreations,
    files: s.openFiles,
    editorFocus: s.pendingEditorFocusRequest,
    editorReveal: s.pendingEditorReveal,
    browsers: s.browserTabsByWorktree,
    groups: s.groupsByWorktree,
    tabs: s.unifiedTabsByWorktree,
    reveal: s.pendingExplorerReveal,
    sidebarOpen: s.rightSidebarOpen,
    sidebarWidth: s.rightSidebarWidth,
    sidebarRoute: s.rightSidebarRouteRequestId,
    explorerViews: s.rightSidebarExplorerViewByWorktree,
    searches: s.fileSearchStateByWorktree
  }
}
