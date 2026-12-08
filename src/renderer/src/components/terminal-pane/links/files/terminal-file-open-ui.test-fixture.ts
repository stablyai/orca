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

export function localhostLinkPortScan(
  worktreeId: string,
  path: string
): ReturnType<typeof useAppStore.getState>['workspacePortScansByKey'] {
  return {
    'local:all': {
      platform: 'linux',
      scannedAt: 0,
      ports: [
        {
          id: 'preview-port',
          kind: 'workspace',
          protocol: 'http',
          port: 4173,
          bindHost: '127.0.0.1',
          connectHost: '127.0.0.1',
          owner: {
            repoId: 'repo-1',
            worktreeId,
            displayName: 'Source',
            path,
            confidence: 'cwd'
          }
        }
      ]
    }
  }
}
