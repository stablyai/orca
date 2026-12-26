import { getGitCurrentBranchNameStrict } from '../../../../shared/git/refs/git-current-branch'
import { canonicalHostedReviewBranchIdentity } from '../../../../shared/worktree/hosted-review/hosted-review-links'
import type { GitPushTarget } from '../../../../shared/worktree/types'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { gitReadOptionsForWorktree } from '../../../git/command-runner/git-runtime-options'
import {
  pushTargetWithLocalBranch,
  resolveDefaultWorktreePushTarget
} from '../../../git/remotes/worktree-push-target-ownership'
import { materializeWorktreePushTargetRemote } from '../../../git/remotes/worktree-push-target-materialization'
import type { LocalGitProvider } from '../../../providers/git/local-provider'
import {
  localGitOptionsForTarget,
  requireRuntimeGitProvider,
  type RuntimeGitCommandHost,
  type RuntimeGitTarget
} from './runtime-git-command-target'

export async function resolveRuntimePushTarget(
  target: RuntimeGitTarget,
  pushTarget: GitPushTarget | undefined
): Promise<GitPushTarget | undefined> {
  if (pushTarget) {
    return pushTarget
  }
  const resolved = await resolveDefaultWorktreePushTarget(
    target.worktree.path,
    target.worktree.pushTarget,
    localGitOptionsForTarget(target)
  )
  return resolved.pushTarget
}

function pushTargetsEqual(
  left: GitPushTarget | undefined,
  right: GitPushTarget | undefined
): boolean {
  if (left === right) {
    return true
  }
  if (!left || !right) {
    return false
  }
  return (
    left.remoteName === right.remoteName &&
    left.branchName === right.branchName &&
    left.remoteUrl === right.remoteUrl &&
    Boolean(left.remoteCreated) === Boolean(right.remoteCreated) &&
    left.localBranchName === right.localBranchName
  )
}

/** Materialize on the worktree host without Store ownership/refspec side effects; persist new push remotes via the resolved worktree's host callback (#17828). */
export async function prepareRuntimeRemoteSync(
  host: RuntimeGitCommandHost,
  target: RuntimeGitTarget,
  pushTarget: GitPushTarget | undefined
): Promise<{ provider: LocalGitProvider; pushTarget: GitPushTarget | undefined }> {
  const provider = requireRuntimeGitProvider(target)
  const gitOptions = localGitOptionsForTarget(target)
  const defaulted = pushTarget
    ? null
    : await resolveDefaultWorktreePushTarget(
        target.worktree.path,
        target.worktree.pushTarget,
        gitOptions
      )
  const effective =
    pushTarget ??
    (defaulted?.pushTarget && defaulted.currentBranch
      ? pushTargetWithLocalBranch(defaulted.pushTarget, defaulted.currentBranch)
      : defaulted?.pushTarget)
  let materialized = effective
    ? await materializeWorktreePushTargetRemote(
        target.worktree.path,
        effective,
        undefined,
        target.repo?.id,
        gitOptions
      )
    : undefined
  if (materialized && defaulted?.currentBranch) {
    const liveBranch = await getGitCurrentBranchNameStrict((args) =>
      gitExecFileAsync(args, gitReadOptionsForWorktree(target.worktree.path, gitOptions))
    )
    if (
      !liveBranch ||
      canonicalHostedReviewBranchIdentity(liveBranch) !==
        canonicalHostedReviewBranchIdentity(defaulted.currentBranch)
    ) {
      throw new Error('Checked-out branch changed while preparing the fork remote.')
    }
  }
  const stored = target.worktree.pushTarget
  const matchesStored =
    materialized !== undefined &&
    stored !== undefined &&
    stored.branchName === materialized.branchName &&
    (stored.remoteName === materialized.remoteName ||
      (stored.remoteUrl !== undefined && stored.remoteUrl === materialized.remoteUrl))
  if (materialized) {
    if (defaulted?.currentBranch) {
      materialized = pushTargetWithLocalBranch(materialized, defaulted.currentBranch)
    } else if (!materialized.localBranchName && matchesStored && stored?.localBranchName) {
      materialized = pushTargetWithLocalBranch(materialized, stored.localBranchName)
    }
  }
  if (
    materialized !== undefined &&
    !pushTargetsEqual(materialized, stored) &&
    (materialized.remoteCreated === true ||
      (matchesStored &&
        (materialized.remoteName !== stored.remoteName ||
          (defaulted !== null && materialized.localBranchName !== stored.localBranchName))))
  ) {
    host.persistMaterializedPushTarget?.(target.worktree, materialized)
  }
  return { provider, pushTarget: materialized }
}
