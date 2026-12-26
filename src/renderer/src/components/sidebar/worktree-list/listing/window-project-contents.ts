import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { PendingCreationRef } from '../../../../../../shared/sidebar-list/row-types'
import { withoutBotListedWorktrees } from '../../../../../../shared/sidebar-list/selection/visible-worktrees'
import type { SidebarProjectContents } from '../../../../../../shared/sidebar-list/windows/popped-out-workspace-filter'
import type { Worktree } from '../../../../../../shared/worktree/types'

/** Reads what this window's own records say stands under each project. */
export function windowProjectContentsReader(
  worktrees: readonly Worktree[],
  botListedWorktreeIdentities: ReadonlySet<string> | undefined,
  repoMap: ReadonlyMap<string, Repo>,
  defaultHostId: ExecutionHostId,
  creations: readonly PendingCreationRef[]
): () => SidebarProjectContents {
  return () => ({
    worktrees: withoutBotListedWorktrees(worktrees, botListedWorktreeIdentities),
    worktreeHostIdOf: (worktree) =>
      getWorktreeExecutionHostId(worktree, repoMap.get(worktree.repoId), defaultHostId),
    creations
  })
}
