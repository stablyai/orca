import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { isFullGitObjectId } from '../../../git/refs/resolution/commit-object-ref'
import {
  resolveLocalWorktreeBaseRef,
  resolveWorktreeBaseCommitOid
} from '../../../git/worktrees/creation/worktree-base-ref-probe'
import {
  localGitOptionsForTarget,
  requireLocalRuntimeGitRoute,
  type RuntimeGitTarget
} from '../../integrations/git/runtime-git-command-target'
import { readRuntimeGitUnlessWslStopped } from '../../integrations/git/runtime-wsl-background-read-gate'
import { InvalidArgumentError } from '../../rpc/rpc-argument-errors'

/** Refuses a base ref Source Control couldn't compare this worktree with, and any change on a folder project. */
export async function assertWorktreeBaseRefUsable(
  target: RuntimeGitTarget,
  baseRef: string | null
): Promise<void> {
  if (
    target.repo &&
    isFolderRepo(target.repo) &&
    getRepoExecutionHostId(target.repo) === target.executionHostId
  ) {
    throw new InvalidArgumentError('Folder mode does not support base refs.')
  }
  if (baseRef !== null && !(await resolvesToCommit(target, baseRef))) {
    throw new InvalidArgumentError(
      `Base ref "${baseRef}" could not be resolved in this worktree's repository. If it exists only on the remote, fetch it first. Nothing was changed.`
    )
  }
}

async function resolvesToCommit(target: RuntimeGitTarget, baseRef: string): Promise<boolean> {
  requireLocalRuntimeGitRoute(target)
  const { path } = target.worktree
  const options = localGitOptionsForTarget(target)
  const commit = await readRuntimeGitUnlessWslStopped(
    target,
    async () =>
      resolveWorktreeBaseCommitOid(
        path,
        await resolveLocalWorktreeBaseRef(path, baseRef, options),
        options
      ),
    true
  )
  // Git also verifies an exclusion such as ^main, printing it as ^<id>.
  return commit !== null && isFullGitObjectId(commit)
}
