import React from 'react'
import { useAppStore } from '@/store'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { openWslOfflineWorkspaceForget } from '../sidebar/workspace-actions/deletion/wsl-offline-workspace-forget'
import { OfflineWslFolderWorkspace, OfflineWslRepo } from './OfflineWslProject'
import { WslBridgeOfflineDriveProjectStrip, WslBridgeOfflineStrip } from './WslBridgeOfflineStrip'
import { useLocalFolderWorkspace } from './use-local-folder-workspace'
import { useWslBridgeOfflineWorkspaceDistro } from './use-wsl-bridge-offline-distro'

/** The open workspace's offline strip; mounted only while the bridge is offline. */
export function WslBridgeOfflineWorkspaceStrip({
  worktreeId
}: {
  worktreeId: string
}): React.JSX.Element | null {
  // A same-id twin on another host is that host's workspace, never offline here.
  const elsewhere = useAppStoreFields(
    ['activeWorktreeId', 'activeWorkspaceExecutionHostId'],
    (s) =>
      s.activeWorktreeId === worktreeId &&
      !!s.activeWorkspaceExecutionHostId &&
      s.activeWorkspaceExecutionHostId !== LOCAL_EXECUTION_HOST_ID
  )
  const scope = parseWorkspaceKey(worktreeId)
  const git = scope?.type === 'folder' ? null : splitWorktreeIdForFilesystem(worktreeId)
  const repo = useAppStoreKey('repos', (repos) =>
    git
      ? getIndexedReposById(repos, git.repoId).find(
          (row) => getRepoExecutionHostId(row) === LOCAL_EXECUTION_HOST_ID
        )
      : undefined
  )
  if (elsewhere) {
    return null
  }
  if (scope?.type === 'folder') {
    return <FolderWorkspaceStrip worktreeId={worktreeId} folderId={scope.folderWorkspaceId} />
  }
  return repo && git ? (
    <OfflineWslRepo
      repo={repo}
      fallback={
        <DriveProjectWorkspaceStrip worktreeId={worktreeId} repo={repo} path={git.worktreePath} />
      }
    >
      {(project) => <WslBridgeOfflineStrip worktreeId={worktreeId} project={project} />}
    </OfflineWslRepo>
  ) : null
}

function FolderWorkspaceStrip({
  worktreeId,
  folderId
}: {
  worktreeId: string
  folderId: string
}): React.JSX.Element | null {
  const folder = useLocalFolderWorkspace(folderId)
  return folder ? (
    <OfflineWslFolderWorkspace folder={folder}>
      {(project) => <WslBridgeOfflineStrip worktreeId={worktreeId} project={project} />}
    </OfflineWslFolderWorkspace>
  ) : null
}

function DriveProjectWorkspaceStrip({
  worktreeId,
  repo,
  path
}: {
  worktreeId: string
  repo: Repo
  path: string
}): React.JSX.Element | null {
  const distro = useWslBridgeOfflineWorkspaceDistro(repo, path)
  if (!distro) {
    return null
  }
  const remove = (): void => {
    const state = useAppStore.getState()
    const worktree = state.getKnownWorktreeById(worktreeId)
    if (worktree) {
      openWslOfflineWorkspaceForget(state, worktree, distro)
    }
  }
  return (
    <WslBridgeOfflineDriveProjectStrip
      worktreeId={worktreeId}
      repo={repo}
      path={path}
      distro={distro}
      onRemove={remove}
    />
  )
}
