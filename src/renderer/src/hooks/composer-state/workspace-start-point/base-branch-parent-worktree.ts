import { useAppStore } from '@/store'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { isWorktreeRetiredByRemoval } from '#shared/worktree/removal/removal-visibility'
import type { Worktree } from '#shared/worktree/types'
import type { ComposerGroups } from '../composer-groups'

/** The worktree on the picked branch; the project's own checkout never becomes a parent by itself. */
export function findBaseBranchWorktreeId(
  baseBranch: string,
  repo: Repo,
  worktrees: readonly Worktree[]
): string | null {
  const ref = baseBranch.startsWith('refs/') ? baseBranch : `refs/heads/${baseBranch}`
  const hostId = getRepoExecutionHostId(repo)
  const match = worktrees.find(
    (worktree) =>
      (worktree.branch.startsWith('refs/') ? worktree.branch : `refs/heads/${worktree.branch}`) ===
        ref &&
      !worktree.isMainWorktree &&
      !worktree.isArchived &&
      !isWorktreeRetiredByRemoval(worktree) &&
      getWorktreeExecutionHostId(worktree, repo) === hostId
  )
  return match?.id ?? null
}

/** `baseBranch` is undefined unless it was picked under Create from. */
export function useBaseBranchParentWorktreeId(
  baseBranch: string | undefined,
  groups: Pick<ComposerGroups, 'runtimeTargetSelection'>
): string | null {
  const { selectedEphemeralVmRecipeId, selectedRepo } = groups.runtimeTargetSelection
  return useAppStore((state) =>
    baseBranch && selectedRepo && !selectedEphemeralVmRecipeId
      ? findBaseBranchWorktreeId(
          baseBranch,
          selectedRepo,
          selectWorktreesByRepo(state)[selectedRepo.id] ?? []
        )
      : null
  )
}
