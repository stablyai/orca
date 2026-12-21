import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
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
    if (!repo || repo.path !== target.repo?.path) {
      throw new Error(WORKSPACE_SELECTOR_NOT_FOUND)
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
