import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { isRepoOnCatalogHost, LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { getFolderWorkspaceWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { isStandaloneTerminalWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import { splitWorktreeId } from '#shared/worktree/id'
import { readAllWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'
import { canWatchLinkedFolder } from '../local-file-io/filesystem-symlink-ancestor'

export type WatchedRootCatalog = Pick<
  RuntimeStore,
  'getAllWorktreeMeta' | 'getAllWorktreeMetaForHost' | 'getFolderWorkspaces' | 'getRepos'
>

/** False for a folder only terminals without a project use, when watching it could spend the user's inotify budget. */
export async function canWatchWorkspaceRoot(
  store: WatchedRootCatalog,
  rootPath: string
): Promise<boolean> {
  const key = normalizeRuntimePathForComparison(rootPath)
  // Rows of other hosts share this catalog, and their paths can match.
  const isRoot = (path = ''): boolean => normalizeRuntimePathForComparison(path) === key
  const folders = store
    .getFolderWorkspaces()
    .filter((folder) => isRepoOnCatalogHost(folder) && isRoot(folder.folderPath))
  const onlyTerminals =
    folders.length > 0 &&
    folders.every((folder) => isStandaloneTerminalWorktree(getFolderWorkspaceWorktree(folder))) &&
    !store.getRepos().some((repo) => isRepoOnCatalogHost(repo) && isRoot(repo.path)) &&
    !Object.keys(readAllWorktreeMetaForHost(store, LOCAL_EXECUTION_HOST_ID)).some((id) =>
      isRoot(splitWorktreeId(id)?.worktreePath)
    )
  return !onlyTerminals || canWatchLinkedFolder(rootPath, rootPath)
}
