import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  FOLDER_WORKSPACE_INSTANCE_SEPARATOR,
  getRepoMainWorktreeId
} from '../../../shared/worktree/id'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import type { Worktree } from '#shared/worktree/types'
import { getWorkspaceOwnershipUpdates } from '#shared/project/host-setup/project-host-setup-lookup'
import { mergeFolderWorkspace } from './folder-workspace-model'
import { getRepoOwnedWorktreeMeta } from './worktree-metadata-ownership'
import type { HostQualifiedWorktreeMetaStore } from '../../persistence/host-qualified-worktree-meta'
import { getIndexedFolderWorkspaceInstanceIds } from '../../persistence/loading-store/worktree-metadata/worktree-meta-structure-index'

/** The repo-scoped projection indexes raw rows and aliases, including a surviving twin's aliases. */
export function readFolderWorkspaceListing(
  store: HostQualifiedWorktreeMetaStore,
  repo: Repo,
  ownerCount: number,
  ownership: Pick<WorktreeMeta, 'projectId' | 'hostId' | 'projectHostSetupId'>,
  resolveMeta: (
    worktreeId: string,
    existing: WorktreeMeta | undefined,
    updates: ReturnType<typeof getWorkspaceOwnershipUpdates>
  ) => Partial<WorktreeMeta>
): Worktree[] {
  const rootId = getRepoMainWorktreeId(repo)
  const hostId = getRepoExecutionHostId(repo)
  const metadata = store.getAllWorktreeMetaForHost?.(hostId, repo.id) ?? store.getAllWorktreeMeta()
  const ids = [rootId]
  const indexed = getIndexedFolderWorkspaceInstanceIds(metadata, rootId)
  const owned = (id: string): boolean => ownerCount === 1 || metadata[id]?.hostId === hostId
  if (indexed) {
    for (const id of indexed) {
      if (owned(id)) {
        ids.push(id)
      }
    }
  } else {
    const prefix = rootId + FOLDER_WORKSPACE_INSTANCE_SEPARATOR
    for (const id in metadata) {
      if (id.startsWith(prefix) && Object.hasOwn(metadata, id) && owned(id)) {
        ids.push(id)
      }
    }
  }
  // Resolve repairs in store order. Sort only the new rows, never the store's index.
  return ids
    .map((id) => {
      const existing = getRepoOwnedWorktreeMeta(repo, id, metadata, ownerCount)
      const updates = getWorkspaceOwnershipUpdates(ownership, existing)
      return mergeFolderWorkspace(repo, id, resolveMeta(id, existing, updates))
    })
    .sort((a, b) => {
      if (a.isMainWorktree !== b.isMainWorktree) {
        return a.isMainWorktree ? -1 : 1
      }
      return (b.createdAt ?? b.lastActivityAt) - (a.createdAt ?? a.lastActivityAt)
    })
}
