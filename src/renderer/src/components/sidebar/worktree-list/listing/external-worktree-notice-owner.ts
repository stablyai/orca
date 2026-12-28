import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { DetectedWorktreeListResult } from '#shared/worktree/types'
import {
  worktreeHostMatchOptions,
  worktreeMatchesHost
} from '@/store/slices/worktrees/listing/worktree-host-ownership'

/** `allRepos` is the unfiltered catalog: a twin hidden from the sidebar still owns its rows. */
export function detectedWorktreesForNotice(
  detected: DetectedWorktreeListResult | undefined,
  repo: Repo,
  allRepos: readonly Repo[]
): DetectedWorktreeListResult | undefined {
  if (!detected) {
    return undefined
  }
  const hostId = getRepoExecutionHostId(repo)
  const options = worktreeHostMatchOptions({ repos: allRepos }, repo.id, hostId)
  return {
    ...detected,
    worktrees: detected.worktrees.filter((worktree) =>
      worktreeMatchesHost(worktree, hostId, options)
    )
  }
}
