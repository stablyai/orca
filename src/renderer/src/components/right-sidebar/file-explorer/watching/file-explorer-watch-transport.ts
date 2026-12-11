import type { FsChangedPayload } from '../../../../../../shared/file-watch/filesystem-change-event'
import type { FileExplorerOperationOwner } from '../tree/file-explorer-types'
import {
  getFileExplorerOperationOwnerFromState,
  type FileExplorerOwnerState
} from '../navigation/file-explorer-operation-owner'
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
  expectedOwner?: FileExplorerOperationOwner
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
  const owner = getFileExplorerOperationOwnerFromState(ownerState, activeWorktreeId)
  if (expectedOwner && JSON.stringify(owner) !== JSON.stringify(expectedOwner)) {
    return undefined
  }
  return owner
}

export function getFileExplorerWatchRuntimeEnvironmentId(
  state: FileExplorerWatchOwnerState,
  activeWorktreeId: string | null,
  expectedOwner?: FileExplorerOperationOwner
): string | null | undefined {
  const owner = getFileExplorerWatchOwner(state, activeWorktreeId, expectedOwner)
  return !owner || owner.kind === 'unresolved'
    ? undefined
    : owner.kind === 'runtime'
      ? owner.environmentId
      : null
}

/** IPC payloads name the SSH connection they were watched on; a local and an SSH root can share a path. */
export function getFileExplorerWatchConnectionId(
  state: FileExplorerWatchOwnerState,
  activeWorktreeId: string | null,
  expectedOwner?: FileExplorerOperationOwner
): string | null {
  const owner = getFileExplorerWatchOwner(state, activeWorktreeId, expectedOwner)
  return owner?.kind === 'ssh' ? owner.connectionId : null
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
