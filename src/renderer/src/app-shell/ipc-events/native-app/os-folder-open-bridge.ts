import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { folderWorkspaceToWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { areRuntimePathsEqual } from '#shared/worktree/visibility/ownership'
import { openAddProjectForLocalFolder } from '@/components/sidebar/project-admission/drop/useSidebarProjectDrop'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { worktreeOwnerMatchesHost } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { isUnsavedDraftDialogOpen } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'

async function openFolderRequestedByOs(folderPath: string): Promise<void> {
  const state = useAppStore.getState()
  const workspace = [
    ...state.allWorktrees(),
    ...selectFolderWorkspaces(state).map(folderWorkspaceToWorktree)
  ].find(
    (candidate) =>
      worktreeOwnerMatchesHost(candidate, LOCAL_EXECUTION_HOST_ID) &&
      areRuntimePathsEqual(candidate.path, folderPath)
  )
  if (workspace) {
    activateAndRevealWorkspace(workspace.id, {
      navigationIntent: 'user-open',
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    return
  }
  // Add Project would replace the open dialog and drop what is typed in it.
  if (!isUnsavedDraftDialogOpen()) {
    await openAddProjectForLocalFolder(folderPath, () => !isUnsavedDraftDialogOpen())
  }
}

function pullOpenedFolder(): void {
  void window.api.ui
    .consumePendingOpenedFolder()
    .then((folderPath) => (folderPath ? openFolderRequestedByOs(folderPath) : undefined))
    .catch((error: unknown) =>
      console.error('Failed to open the folder requested by the OS:', error)
    )
}

/** A folder from Open With or another app: show its workspace, or offer to add it. */
export function registerOsFolderOpenBridge(unsubs: (() => void)[]): void {
  // Startup restoration replaces the active workspace; keep the folder in main until it finishes.
  if (!useAppStore.getState().workspaceSessionReady) {
    const unsubscribe = subscribeAppStoreKeys(['workspaceSessionReady'], () => {
      if (useAppStore.getState().workspaceSessionReady) {
        unsubscribe()
        registerOsFolderOpenBridge(unsubs)
      }
    })
    unsubs.push(unsubscribe)
    return
  }
  unsubs.push(window.api.ui.onOpenedFolderPending(pullOpenedFolder))
  pullOpenedFolder()
}
