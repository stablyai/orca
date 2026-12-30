import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import { findFolderWorkspaceRecord } from '@/store/folder-workspaces/folder-workspace-record-index'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { isSharedFolderWorkspaceId } from '../../../../../shared/workspace/identity/shared-folder-workspace-id'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { folderIdOfSelector } from '../../../../../shared/workspace/identity/workspace-scope'

export type QuickCommandWorkspaceScope = { id: string; label: string }

/** The scope id commands added in this workspace save under: its repo, or its own `folder:<id>` key. */
export function getQuickCommandScopeCandidate(worktreeId: string): string | null {
  // Why: a bot shared with this account runs on someone else's computer.
  if (
    worktreeId === FLOATING_TERMINAL_WORKTREE_ID ||
    isSharedFolderWorkspaceId(folderIdOfSelector(worktreeId))
  ) {
    return null
  }
  return getRepoIdFromWorktreeId(worktreeId)
}

/** The name of `hostId`'s copy; a row without its own host stamp still answers by id. */
export function findFolderNameOnHost(
  folders: readonly FolderWorkspace[],
  folderId: string,
  hostId: ExecutionHostId | undefined
): string | undefined {
  const folder =
    (hostId && findFolderWorkspaceRecord(folders, folderId, hostId)) ??
    findFolderWorkspaceRecord(folders, folderId)
  return folder?.name
}

/** Null until the workspace's project or folder (a bot's page is one) is in the catalog. */
export function useQuickCommandWorkspaceScope(
  worktreeId: string,
  hostId?: ExecutionHostId
): QuickCommandWorkspaceScope | null {
  const candidate = getQuickCommandScopeCandidate(worktreeId)
  const folderId = candidate ? folderIdOfSelector(candidate) : undefined
  const repoLabel = useAppStoreKey('repos', (repos) => {
    const repo = candidate && !folderId ? getIndexedReposById(repos, candidate)[0] : undefined
    return repo ? repo.displayName || repo.path : null
  })
  const folderLabel = useAppStoreKey('folderWorkspaces', (folders) =>
    folderId ? (findFolderNameOnHost(folders, folderId, hostId) ?? null) : null
  )
  const label = folderId ? folderLabel : repoLabel
  return candidate && label !== null ? { id: candidate, label } : null
}
