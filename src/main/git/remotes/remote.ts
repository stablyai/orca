import {
  MERGE_RECONCILIATION_PULL_ARGS,
  normalizeGitErrorMessage,
  pullArgsSpecifyReconciliation,
  runPullWithDivergenceFallback
} from '../../../shared/git/remotes/git-remote-error'
import type { GitPullResult } from '../../../shared/git/status/git-status-types'
import { getGitCurrentBranchName } from '../../../shared/git/refs/git-current-branch'
import {
  type GitCommandRunner,
  getGitUpstreamStatusForUpstreamName,
  resolveEffectiveGitUpstream,
  upstreamNamesBranch
} from '../../../shared/git/remotes/git-effective-upstream'
import {
  extractDestinationBranch,
  resolveConfiguredGitPushTarget
} from '../../../shared/git/remotes/git-push-target-resolution'
import { resolveGitDefaultPushRemote } from '../../../shared/git/remotes/preferred-git-remote'
import type { GitPushLease, GitPushTarget } from '../../../shared/worktree/types'

import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../command-runner/git-runtime-options'
import {
  postponeRepoRefMaintenance,
  withRepoRefMaintenancePaused
} from '../refs/maintenance/local-repo-ref-maintenance'
import { validateGitPushTarget } from './push-target-validation'
import { assertBranchOwnsPushTarget } from './worktree-push-target-ownership'
import {
  readUnmappedPushBranch,
  refreshUnmappedBranch,
  rememberRecordedBranch,
  unmappedBranchPushConfigArgs
} from './unmapped-remote-branch'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { fetchForkRemoteWithStaleRefspecRepair } from '../refs/fork-remotes/fork-remote-stale-branch-refspec'
import {
  runWithGitReadCacheInvalidation,
  gitDiffReadDedupe,
  invalidateGitStatusReads,
  statusReadLeaseOwner
} from '../source-control/git-read-cache-invalidation'
import {
  AUTOSTASH_REAPPLY_CONFLICT,
  readOperationInProgress
} from '../source-control/mutations/git-conflict-operation'
import { clearEffectiveUpstreamStatusCachesForWorktree } from '../source-control/upstream/effective-upstream-status-cache'
import {
  invalidateGitUpstreamStatusReads,
  getUpstreamStatus,
  recordSyncFetch,
  syncFetchConfig,
  canReuseSyncComparison
} from '../source-control/upstream/upstream'
import { probeDivergedUpstream } from '../source-control/upstream/diverged-upstream-probe'
import { nativeAndWslGitUpstreamStatusReadOwner } from '../source-control/upstream/git-upstream-status-read-owner'
import { runWithGitWorktreeOperationLock } from '../../../shared/git/worktrees/git-worktree-operation-lock'
import { trackGitOperationWriters } from '../command-runner/git-writer-lifetime'
import { isPullRebaseConfigured } from './pull-rebase-config'
import {
  gitWithDanglingCheckpointRefRecovery,
  withDanglingCheckpointRefRecovery
} from './dangling-checkpoint-ref-recovery'

async function explicitPushTarget(runGit: GitCommandRunner, target: GitPushTarget) {
  // A full ref would let a detached HEAD create a missing remote branch; Git refuses the short name.
  const prefix = (await getGitCurrentBranchName(runGit)) ? 'refs/heads/' : ''
  return { remote: target.remoteName, refspec: `HEAD:${prefix}${target.branchName}` }
}

/** Any fetch moves the tracking ref that a bare lease trusts, so name the commit the user saw. */
async function displayedRemoteTip(
  runGit: GitCommandRunner,
  { upstreamName, upstreamOid }: GitPushLease,
  remoteName: string,
  refspec: string
): Promise<string> {
  const branch = extractDestinationBranch(refspec, (await getGitCurrentBranchName(runGit)) ?? '')
  // With a separate push remote, the commit on screen says nothing about the branch being pushed.
  return upstreamNamesBranch(upstreamName, remoteName, branch)
    ? `=refs/heads/${branch}:${upstreamOid}`
    : ''
}

export async function gitPush(
  worktreePath: string,
  _publish = false,
  pushTarget?: GitPushTarget,
  options: { forceWithLease?: boolean; pushLease?: GitPushLease } & GitRuntimeOptions = {}
): Promise<void> {
  // Mid-am HEAD holds only part of the patch series; publishing it would push an incomplete branch.
  if ((await readOperationInProgress(worktreePath, options)) === 'git am') {
    throw new Error('Finish or abort the git am in progress before pushing.')
  }
  try {
    if (pushTarget) {
      await validateGitPushTarget(worktreePath, pushTarget, options)
    }
    const runGit: GitCommandRunner = (args) =>
      gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, options))
    // Honor configured fork push targets; Git's default remote applies only to first publication.
    const resolution = pushTarget
      ? { kind: 'target' as const, ...(await explicitPushTarget(runGit, pushTarget)) }
      : await resolveConfiguredGitPushTarget(runGit)
    if (resolution.kind === 'rejected') {
      // The renderer shows only prefixed diagnostic lines; without one it says to check the connection.
      throw new Error(`fatal: ${resolution.message}`)
    }
    const remoteName = resolution.remote ?? (await resolveGitDefaultPushRemote(runGit))
    const refspec = resolution.kind === 'target' ? resolution.refspec : 'HEAD'
    const expectedRemoteTip = pushTarget?.formerBranchTip
      ? `=refs/heads/${pushTarget.branchName}:${pushTarget.formerBranchTip}`
      : resolution.kind === 'first-publish' && resolution.requireAbsentRemoteBranch
        ? `=refs/heads/${resolution.requireAbsentRemoteBranch}:`
        : options.forceWithLease && options.pushLease
          ? await displayedRemoteTip(runGit, options.pushLease, remoteName, refspec)
          : ''
    const unmapped = await readUnmappedPushBranch(runGit, worktreePath, remoteName, refspec)
    const args = [
      ...(unmapped ? unmappedBranchPushConfigArgs(unmapped) : []),
      'push',
      ...(options.forceWithLease ? [`--force-with-lease${expectedRemoteTip}`] : []),
      '--set-upstream',
      '--end-of-options',
      remoteName,
      refspec
    ]
    if (pushTarget) {
      await assertBranchOwnsPushTarget(worktreePath, pushTarget, options)
    }
    await runGit(args)
    if (unmapped) {
      await rememberRecordedBranch(runGit, unmapped)
    }
  } catch (error) {
    throw new Error(normalizeGitErrorMessage(error, 'push'))
  } finally {
    invalidateGitUpstreamStatusReads()
    // Git status never names an upstream the clone does not fetch, so a cached "unpublished" would outlive the push.
    await clearEffectiveUpstreamStatusCachesForWorktree(worktreePath, options)
    statusReadLeaseOwner.invalidate()
  }
}

async function runGitFetch(
  worktreePath: string,
  pushTarget: GitPushTarget | undefined,
  options: GitRuntimeOptions,
  { prune }: { prune: boolean }
): Promise<void> {
  const fetchArgs = prune ? ['fetch', '--prune'] : ['fetch']
  invalidateGitUpstreamStatusReads()
  try {
    if (pushTarget) {
      const target = await validateGitPushTarget(worktreePath, pushTarget, options)
      const runtimeOptions = gitOptionsForWorktree(worktreePath, options)
      const fetchTarget = async (refspecs: string[] = []) => {
        const args = [...fetchArgs, '--end-of-options', target.remoteName, ...refspecs]
        await gitWithDanglingCheckpointRefRecovery(worktreePath, options, args)
      }
      if (!prune) {
        await fetchTarget([
          `+refs/heads/${target.branchName}:refs/remotes/${target.remoteName}/${target.branchName}`
        ])
        return
      }
      await fetchForkRemoteWithStaleRefspecRepair(
        (args, cwd) => gitExecFileAsync(args, { ...runtimeOptions, cwd }),
        worktreePath,
        target.remoteName,
        fetchTarget
      )
      await refreshUnmappedBranch(worktreePath, options, target, { prune })
      return
    }
    await gitWithDanglingCheckpointRefRecovery(worktreePath, options, fetchArgs)
    await refreshUnmappedBranch(worktreePath, options, undefined, { prune })
  } finally {
    // Sync reads upstream status right after fetch; always force a fresh patch-equivalence walk.
    invalidateGitUpstreamStatusReads()
    // Fetch can create origin/<branch> for a branch with no upstream; drop cached upstream answers for this repo.
    await clearEffectiveUpstreamStatusCachesForWorktree(worktreePath, options)
    // A status read still pending across Fetch may hold the old answer; later polls must start fresh.
    statusReadLeaseOwner.invalidate()
  }
}

async function gitPullWithArgs(
  worktreePath: string,
  pullArgs: string[],
  pushTarget?: GitPushTarget,
  options: GitRuntimeOptions = {},
  afterFetch?: boolean
): Promise<GitPullResult> {
  // Pulling under any paused operation (including git am, which Git allows) would move HEAD mid-operation.
  const operation = await readOperationInProgress(worktreePath, options)
  if (operation) {
    throw new Error(`Finish or abort the ${operation} in progress before pulling.`)
  }
  try {
    const execOptions = gitOptionsForWorktree(worktreePath, options)
    const runGit = (args: string[]) => gitExecFileAsync(args, execOptions)
    const target = pushTarget
      ? await validateGitPushTarget(worktreePath, pushTarget, options)
      : undefined
    if (!afterFetch) {
      await refreshUnmappedBranch(worktreePath, options, target)
    }
    let upstream = target ? null : await resolveEffectiveGitUpstream(runGit)
    let effectivePullArgs = pullArgs
    if (
      !pullArgsSpecifyReconciliation(pullArgs) &&
      (await isPullRebaseConfigured(runGit)) &&
      !(
        afterFetch &&
        !target &&
        pullArgs.length === 0 &&
        (await canReuseSyncComparison(worktreePath, options, runGit, upstream))
      )
    ) {
      const exact = { ...options, divergedProbeMode: 'exact' as const }
      nativeAndWslGitUpstreamStatusReadOwner.invalidate()
      let status = upstream
        ? await getGitUpstreamStatusForUpstreamName(runGit, upstream, (name) =>
            probeDivergedUpstream(worktreePath, name, exact)
          )
        : await getUpstreamStatus(worktreePath, target, exact)
      if (
        !status.hasPatchIdCollision &&
        (status.ahead > 0 || (!status.hasUpstream && (target || status.hasConfiguredPushTarget)))
      ) {
        // A legacy branch can track origin/main while Pull follows origin/<branch>, outside the fetch refspec.
        const fetchTarget =
          target ?? (upstream && !upstream.isConfiguredUpstream ? upstream : undefined)
        await runGitFetch(worktreePath, fetchTarget, options, { prune: false })
        status = await getUpstreamStatus(worktreePath, fetchTarget, exact)
        if (status.ahead && status.behind && !status.hasPatchIdCollision && !status.headOid) {
          throw new Error('Could not compare local and upstream commits safely. Retry Pull.')
        }
        if (!fetchTarget) {
          upstream = await resolveEffectiveGitUpstream(runGit)
        }
      }
      if (status.hasPatchIdCollision) {
        // The twin merge overrides pull.rebase; keep honoring pull.ff=only.
        const ffOnly = status.pullFastForwardOnly ? ['--ff-only'] : []
        effectivePullArgs = [...MERGE_RECONCILIATION_PULL_ARGS, ...ffOnly, ...pullArgs]
      }
    }
    const pullTarget = target ?? (upstream && !upstream.isConfiguredUpstream ? upstream : null)
    // git pull strips --end-of-options before invoking child git fetch; reject option-like names.
    if (pullTarget?.remoteName.startsWith('-') || pullTarget?.branchName.startsWith('-')) {
      throw new Error('Cannot pull from a remote or branch name starting with "-".')
    }
    const ref = pullTarget
      ? ['--end-of-options', pullTarget.remoteName, `refs/heads/${pullTarget.branchName}`]
      : []
    if (target) {
      await assertBranchOwnsPushTarget(worktreePath, target, options)
    }
    const pullStderr = await withDanglingCheckpointRefRecovery(worktreePath, options, () =>
      runPullWithDivergenceFallback(effectivePullArgs, (args) =>
        runGit(['pull', ...args, ...ref]).then(({ stderr }) => stderr)
      )
    )
    // An autoStash pull can land yet leave the reapplied edits conflicted, with Git exiting 0.
    // Why stderr only: stdout's diffstat lists file names that could match the message.
    return { autostashConflict: AUTOSTASH_REAPPLY_CONFLICT.test(pullStderr) }
  } catch (error) {
    throw new Error(normalizeGitErrorMessage(error, 'pull'))
  } finally {
    gitDiffReadDedupe.clear()
    invalidateGitStatusReads([worktreePath])
    invalidateGitUpstreamStatusReads()
    // Pull fetches and can create origin/<branch> for a branch with no upstream; drop cached upstream answers for this repo.
    await clearEffectiveUpstreamStatusCachesForWorktree(worktreePath, options)
  }
}

export async function gitPull(
  worktreePath: string,
  pushTarget?: GitPushTarget,
  options: GitRuntimeOptions = {},
  afterFetch?: boolean
): Promise<GitPullResult> {
  // Respect the configured pull strategy and surface conflicts through the existing resolution flow.
  postponeRepoRefMaintenance()
  const lifetime = trackGitOperationWriters(options)
  return withRepoRefMaintenancePaused(
    'git-pull',
    () =>
      runWithGitWorktreeOperationLock(
        worktreePath,
        options.signal,
        () => gitPullWithArgs(worktreePath, [], pushTarget, lifetime.options, afterFetch),
        lifetime.waitForWriters
      ),
    lifetime.waitForWriters
  )
}

export async function gitFastForward(
  worktreePath: string,
  pushTarget?: GitPushTarget,
  options: GitRuntimeOptions = {}
): Promise<GitPullResult> {
  postponeRepoRefMaintenance()
  const lifetime = trackGitOperationWriters(options)
  return withRepoRefMaintenancePaused(
    'git-fast-forward',
    () =>
      runWithGitWorktreeOperationLock(
        worktreePath,
        options.signal,
        () =>
          runWithGitReadCacheInvalidation(() =>
            gitPullWithArgs(worktreePath, ['--ff-only'], pushTarget, lifetime.options)
          ),
        lifetime.waitForWriters
      ),
    lifetime.waitForWriters
  )
}

export async function gitFetch(
  worktreePath: string,
  pushTarget?: GitPushTarget,
  options: GitRuntimeOptions = {},
  forSync?: boolean
): Promise<void> {
  // Pruning needs packed-refs.lock; wait for an idle pack's rewrite window rather than failing Fetch.
  postponeRepoRefMaintenance()
  const lifetime = trackGitOperationWriters(options)
  try {
    const startedAt = Date.now()
    const config =
      forSync && !pushTarget
        ? await syncFetchConfig((args) =>
            gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, lifetime.options))
          )
        : undefined
    await withRepoRefMaintenancePaused(
      'git-fetch',
      () => runGitFetch(worktreePath, pushTarget, lifetime.options, { prune: true }),
      lifetime.waitForWriters
    )
    if (config) {
      recordSyncFetch(worktreePath, options, startedAt, config)
    }
  } catch (error) {
    throw new Error(normalizeGitErrorMessage(error, 'fetch'))
  }
}
