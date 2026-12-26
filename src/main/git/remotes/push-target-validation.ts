import type { GitPushTarget } from '../../../shared/worktree/types'
import { assertValidGitPushTarget } from '../../../shared/git/remotes/git-push-target-validation'
import { formatRejectedPushTargetMessage } from '#shared/git/remotes/git-push-target-resolution'
import { getGitCurrentBranchName } from '#shared/git/refs/git-current-branch'
import { readOwnedFormerBranchTip } from '../source-control/upstream/former-branch-name'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import type { GitExecOptions as GitCommandExecOptions } from '../command-runner/git-exec-options'

type GitExecOptions = Pick<GitCommandExecOptions, 'wslDistro' | 'admissionTier'>

export async function validateGitPushTarget(
  repoPath: string,
  target: unknown,
  options: GitExecOptions = {}
): Promise<GitPushTarget> {
  assertValidGitPushTarget(target)
  const runGit = (args: string[]): Promise<{ stdout: string }> =>
    gitExecFileAsync(args, { cwd: repoPath, ...options })
  await runGit(['check-ref-format', '--branch', target.branchName])
  if (target.formerBranchTip) {
    // The status behind this target can be stale: the old name may now be another branch.
    const branch = (await getGitCurrentBranchName(runGit)) ?? 'HEAD'
    if (!(await readOwnedFormerBranchTip(runGit, branch, target))) {
      const { remoteName, branchName } = target
      throw new Error(`fatal: ${formatRejectedPushTargetMessage(branch, remoteName, branchName)}`)
    }
  }
  return target
}
