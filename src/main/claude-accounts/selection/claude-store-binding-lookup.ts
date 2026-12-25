import type { Store } from '../../persistence/loading-store/store'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import { splitWorktreeId } from '../../../shared/worktree/id'
import { installClaudeWorkspaceBindingLookup } from './claude-workspace-account-binding'

export function installClaudeStoreBindingLookup(store: Store): void {
  installClaudeWorkspaceBindingLookup({
    getRepo: (id) => store.getRepo(id),
    getFolderWorkspace: (id) => store.getFolderWorkspace(id),
    getProjectGroups: () => store.getProjectGroups(),
    getWorktree: (id) => {
      const repoId = splitWorktreeId(id)?.repoId
      const repo = repoId ? store.getRepo(repoId) : undefined
      return repo
        ? (store.getWorktreeMetaForHost(id, getRepoExecutionHostId(repo)) ??
            store.getWorktreeMeta(id))
        : store.getWorktreeMeta(id)
    }
  })
}
