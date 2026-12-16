import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  FOLDER_WORKSPACE_INSTANCE_SEPARATOR,
  getRepoMainWorktreeId
} from '../../../shared/worktree/id'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import type { HostQualifiedWorktreeMetaStore } from '../../persistence/host-qualified-worktree-meta'
import { getIndexedFolderWorkspaceInstanceIds } from '../../persistence/loading-store/worktree-metadata/worktree-meta-structure-index'

/** Use the indexed catalog for sole owners. A twin's instances may exist only in host-qualified metadata. */
export function readFolderWorkspaceListing(
  store: HostQualifiedWorktreeMetaStore,
  repo: Repo,
  ownerCount: number
): { ids: string[]; metadata: Record<string, WorktreeMeta> } {
  const rootId = getRepoMainWorktreeId(repo)
  const hostId = getRepoExecutionHostId(repo)
  const metadata =
    ownerCount > 1 && store.getAllWorktreeMetaForHost
      ? store.getAllWorktreeMetaForHost(hostId, repo.id)
      : store.getAllWorktreeMeta()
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
  return { ids, metadata }
}
