import type { AppState } from '@/store/types'
import {
  selectWslBridgeOfflineLocalPath,
  selectWslBridgeOfflineRepoDistro,
  selectWslBridgeOfflineWorkspaceDistro,
  wslBridgeOfflineMappedDistro
} from '@/components/wsl-move/wsl-bridge-offline'
import { readWslMappedDriveShare } from '@/components/wsl-move/wsl-mapped-drive-share-store'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { toWorktreeDeleteIdentities, type WorktreeDeleteIdentity } from './worktree-delete-request'

/**
 * The distro an offline workspace sits in: its project's (a WSL or mapped-drive project), or its
 * own (a Windows-drive project's workspace inside WSL). Pure path checks against the shares drive
 * letters last mapped to, so deciding it never touches the distro.
 */
export function wslOfflineWorkspaceDistro(
  state: Pick<AppState, 'wslBridgeOffline' | 'repos'>,
  worktree: Pick<Worktree, 'path' | 'repoId' | 'hostId'>
): string | null {
  // Only this computer's rows go offline; a same-id twin on another host never does.
  if (worktree.hostId && worktree.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const repo = state.repos.find(
    (row) => row.id === worktree.repoId && getRepoExecutionHostId(row) === LOCAL_EXECUTION_HOST_ID
  )
  if (!repo) {
    return null
  }
  const projectPath = selectWslBridgeOfflineLocalPath(state, repo)
  return (
    selectWslBridgeOfflineRepoDistro(state, repo) ??
    wslBridgeOfflineMappedDistro(projectPath, readWslMappedDriveShare(projectPath)) ??
    selectWslBridgeOfflineWorkspaceDistro(state, repo, worktree.path, {
      owner: readWslMappedDriveShare(projectPath),
      workspace: readWslMappedDriveShare(worktree.path)
    })
  )
}

/** Offers Remove from Orca: an offline workspace's files can't be reached, so Orca only forgets it. */
export function openWslOfflineWorkspaceForget(
  state: Pick<AppState, 'openModal'>,
  target: WorktreeDeleteIdentity & Pick<Worktree, 'displayName'>,
  distro: string
): void {
  state.openModal('forget-ssh-workspace', {
    worktreeId: target.id,
    worktreeDeleteIdentities: toWorktreeDeleteIdentities([target]),
    displayName: target.displayName,
    resolution: { kind: 'wsl-offline', distro, executionHostId: target.hostId ?? null }
  })
}
