import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { DetectedWorktreeListResult } from '../../../../../../shared/worktree/types'
import { worktreeMatchesHost } from '@/store/slices/worktrees/listing/worktree-host-ownership'

export function detectedWorktreesForNotice(
  detected: DetectedWorktreeListResult | undefined,
  repo: Repo
): DetectedWorktreeListResult | undefined {
  if (!detected) {
    return undefined
  }
  const hostId = getRepoExecutionHostId(repo)
  return {
    ...detected,
    worktrees: detected.worktrees.filter((worktree) => worktreeMatchesHost(worktree, hostId))
  }
}
