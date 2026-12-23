import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { getRepoMainWorktreeId } from '../../../shared/worktree/id'
import type { RuntimeGitTarget } from '../integrations/git/runtime-git-command-target'
import type { RuntimeStore } from './runtime-store-contract'
import { folderIdOfSelector } from '../../../shared/workspace/identity/workspace-scope'
import {
  folderCatalogOf,
  resolveKeyedFolderWorkspace,
  WORKSPACE_SELECTOR_NOT_FOUND
} from '../workspaces/catalog/workspace-selector-candidates'

export function assertGitTargetStillRegistered(
  store: RuntimeStore,
  selector: string,
  target: RuntimeGitTarget
): void {
  if (folderIdOfSelector(selector) === undefined) {
    const { repoId } = target.worktree
    const repo = store.getRepoForHost
      ? store.getRepoForHost(repoId, target.executionHostId)
      : store
          .getRepos()
          .find(
            (row) => row.id === repoId && getRepoExecutionHostId(row) === target.executionHostId
          )
    if (
      !repo ||
      !target.repo ||
      repo.path !== target.repo.path ||
      isFolderRepo(repo) !== isFolderRepo(target.repo)
    ) {
      throw new Error(WORKSPACE_SELECTOR_NOT_FOUND)
    }
    if (isFolderRepo(repo)) {
      // Child sessions share the parent's directory and retire independently.
      const { id, instanceId, path } = target.worktree
      const session = store.getWorktreeMetaForHost
        ? store.getWorktreeMetaForHost(id, target.executionHostId)
        : (
            store.getAllWorktreeMetaForHost?.(target.executionHostId, repoId) ??
            store.getAllWorktreeMeta()
          )[id]
      if (
        (!session && id !== getRepoMainWorktreeId(repo)) ||
        (session?.hostId && session.hostId !== target.executionHostId) ||
        (session?.taskFolderRoot || repo.path) !== path ||
        (session && session.instanceId !== instanceId)
      ) {
        throw new Error(WORKSPACE_SELECTOR_NOT_FOUND)
      }
    }
    return
  }
  // Removing a folder leaves the checkout intact. Recheck its registration without another stat.
  const folder = resolveKeyedFolderWorkspace(folderCatalogOf(store), selector)
  if (
    folder?.folderPath !== target.worktree.path ||
    folder.executionHostId !== target.executionHostId
  ) {
    throw new Error(WORKSPACE_SELECTOR_NOT_FOUND)
  }
}
