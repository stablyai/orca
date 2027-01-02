import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { isRepoHiddenFromProjects } from '#shared/project/catalog/hidden-projects'
import {
  getRepoHostIdentityForParts,
  type HostScopedRepoKey
} from '#shared/repository/repo-host-identity'
import { isGitRepoKind } from '#shared/repository/repo-kind'
import type { Repo, WorktreeVisibilityDefaults } from '#shared/repository/repo-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { DetectedWorktreeListResult, Worktree } from '#shared/worktree/types'

export type ExternalWorktreeNoticeArgs = {
  repos: readonly Repo[]
  allRepos: readonly Repo[]
  visibleWorktrees?: readonly Worktree[]
  detectedWorktreesByRepo: Readonly<Record<string, DetectedWorktreeListResult | undefined>>
  filterRepoIds?: readonly string[]
  settings?: Pick<GlobalSettings, 'worktreeVisibilityDefaults'> | null
  visibilityDefaultsByHost?: Partial<Record<ExecutionHostId, WorktreeVisibilityDefaults | null>>
}

/** Whether a listed project may show a notice about worktrees made outside Orca. */
export function createExternalWorktreeNoticeFilter(
  args: ExternalWorktreeNoticeArgs
): (repo: Repo, repoKey: HostScopedRepoKey) => boolean {
  const visibleRepoKeys = args.visibleWorktrees
    ? new Set(
        args.visibleWorktrees.map((worktree) =>
          getRepoHostIdentityForParts(
            worktree.repoId,
            getWorktreeExecutionHostId(worktree, undefined)
          )
        )
      )
    : null
  const filterRepoIds = args.filterRepoIds?.length ? new Set(args.filterRepoIds) : null
  return (repo, repoKey) =>
    (!filterRepoIds || filterRepoIds.has(repo.id)) &&
    (!visibleRepoKeys || visibleRepoKeys.has(repoKey)) &&
    isGitRepoKind(repo) &&
    // A hidden project draws nothing in the sidebar, notices included.
    !isRepoHiddenFromProjects(repo)
}
