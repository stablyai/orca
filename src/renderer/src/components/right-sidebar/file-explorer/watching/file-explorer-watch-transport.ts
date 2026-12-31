import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { FsChangedPayload } from '#shared/file-watch/filesystem-change-event'
import type { FileExplorerOperationOwner } from '@/lib/files/explorer/file-explorer-types'
import {
  getFileExplorerOperationOwnerFromState,
  type FileExplorerOwnerState
} from '@/lib/files/explorer/file-explorer-operation-owner'
import {
  isWorktreeCatchUpPayload,
  ORCA_WORKTREE_FILE_CHANGE_EVENT
} from '@/runtime/files/watching/worktree-file-change-event'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

type FileExplorerWatchOwnerState = Pick<
  FileExplorerOwnerState,
  'settings' | 'repos' | 'worktreesByRepo'
> &
  Partial<Omit<FileExplorerOwnerState, 'settings' | 'repos' | 'worktreesByRepo'>>

function getFileExplorerWatchOwner(
  state: FileExplorerWatchOwnerState,
  activeWorktreeId: string | null,
  expectedOwner?: FileExplorerOperationOwner,
  hostId?: ExecutionHostId
): FileExplorerOperationOwner | undefined {
  const ownerState: FileExplorerOwnerState = {
    activeWorktreeId: state.activeWorktreeId,
    activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId,
    settings: state.settings,
    repos: state.repos,
    worktreesByRepo: selectWorktreesByRepo(state),
    detectedWorktreesByRepo: selectDetectedWorktreesByRepo(state) ?? {},
    folderWorkspaces: selectFolderWorkspaces(state) ?? [],
    projectGroups: state.projectGroups ?? [],
    restoredRuntimeHostIdByWorkspaceSessionKey:
      state.restoredRuntimeHostIdByWorkspaceSessionKey ?? {}
  }
  const owner = getFileExplorerOperationOwnerFromState(ownerState, activeWorktreeId, hostId)
  if (expectedOwner && JSON.stringify(owner) !== JSON.stringify(expectedOwner)) {
    return undefined
  }
  return owner
}

export function getFileExplorerWatchTarget(
  state: FileExplorerWatchOwnerState,
  activeWorktreeId: string | null,
  expectedOwner?: FileExplorerOperationOwner,
  hostId?: ExecutionHostId
): { runtimeEnvironmentId: string | null | undefined; watchConnectionId: string | null } {
  const owner = getFileExplorerWatchOwner(state, activeWorktreeId, expectedOwner, hostId)
  if (!owner || owner.kind === 'unresolved') {
    return { runtimeEnvironmentId: undefined, watchConnectionId: null }
  }
  return {
    runtimeEnvironmentId: owner.kind === 'runtime' ? owner.environmentId : null,
    // Local and SSH roots can share a path.
    watchConnectionId: owner?.kind === 'ssh' ? owner.connectionId : null
  }
}

export function subscribeFileExplorerWatch(
  activeRuntimeEnvironmentId: string | null,
  watchConnectionId: string | null,
  handleFsChanged: (payload: FsChangedPayload) => void
): () => void {
  const handleRuntimeChange = (
    event: WindowEventMap[typeof ORCA_WORKTREE_FILE_CHANGE_EVENT]
  ): void => {
    if (event.detail.runtimeEnvironmentId === activeRuntimeEnvironmentId) {
      handleFsChanged(event.detail.payload)
    }
  }
  // IPC trees also need synthesized catch-up after watch reacquisition.
  const handleCatchUp = (event: WindowEventMap[typeof ORCA_WORKTREE_FILE_CHANGE_EVENT]): void => {
    if (
      event.detail.runtimeEnvironmentId === null &&
      isWorktreeCatchUpPayload(event.detail.payload) &&
      (event.detail.payload.connectionId ?? null) === watchConnectionId
    ) {
      handleFsChanged(event.detail.payload)
    }
  }
  let unsubscribeListener: (() => void) | null = null
  if (activeRuntimeEnvironmentId?.trim()) {
    // The app watcher owns recovery; a separate stream would strand this consumer after reconnect.
    window.addEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, handleRuntimeChange)
  } else {
    unsubscribeListener = window.api.fs.onFsChanged((payload) => {
      if ((payload.connectionId ?? null) === watchConnectionId) {
        handleFsChanged(payload)
      }
    })
    window.addEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, handleCatchUp)
  }
  return () => {
    window.removeEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, handleRuntimeChange)
    window.removeEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, handleCatchUp)
    unsubscribeListener?.()
  }
}
