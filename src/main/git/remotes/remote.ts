import {
  normalizeGitErrorMessage,
  runPullWithDivergenceFallback
} from '../../../shared/git/remotes/git-remote-error'
import type { GitPullResult } from '../../../shared/git/status/git-status-types'
import { resolveEffectiveGitUpstream } from '../../../shared/git/remotes/git-effective-upstream'
import { resolveConfiguredGitPushTarget } from '../../../shared/git/remotes/git-push-target-resolution'
import type { GitPushTarget } from '../../../shared/worktree/types'

import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../command-runner/git-runtime-options'
import {
  postponeRepoRefMaintenance,
  withRepoRefMaintenancePaused
} from '../refs/maintenance/local-repo-ref-maintenance'
import { validateGitPushTarget } from './push-target-validation'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { fetchForkRemoteWithStaleRefspecRepair } from '../refs/fork-remotes/fork-remote-stale-branch-refspec'
import {
  runWithGitReadCacheInvalidation,
  statusReadLeaseOwner
} from '../source-control/git-read-cache-invalidation'
import {
  AUTOSTASH_REAPPLY_CONFLICT,
  readOperationInProgress
} from '../source-control/mutations/git-conflict-operation'
import { clearEffectiveUpstreamStatusCachesForWorktree } from '../source-control/upstream/effective-upstream-status-cache'
import { invalidateGitUpstreamStatusReads } from '../source-control/upstream/upstream'
import { runWithGitWorktreeOperationLock } from '../../../shared/git/worktrees/git-worktree-operation-lock'
import { trackGitOperationWriters } from '../command-runner/git-writer-lifetime'

function explicitPushTarget(target: GitPushTarget): { remote: string; refspec: string } {
  return { remote: target.remoteName, refspec: `HEAD:${target.branchName}` }
}

export async function gitPush(
  worktreePath: string,
  _publish = false,
  pushTarget?: GitPushTarget,
  options: { forceWithLease?: boolean } & GitRuntimeOptions = {}
): Promise<void> {
  // Mid-am HEAD holds only part of the patch series; publishing it would push an incomplete branch.
  if ((await readOperationInProgress(worktreePath, options)) === 'git am') {
    throw new Error('Finish or abort the git am in progress before pushing.')
  }
  try {
    if (pushTarget) {
      await validateGitPushTarget(worktreePath, pushTarget, options)
    }
    // Honor configured fork push targets; use origin/HEAD only for first publication.
    const resolution = pushTarget
      ? { kind: 'target' as const, ...explicitPushTarget(pushTarget) }
      : await resolveConfiguredGitPushTarget((args) =>
          gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, options))
        )
    if (resolution.kind === 'rejected') {
      throw new Error(resolution.message)
    }
    const forceWithLeaseArg = options.forceWithLease
      ? resolution.kind === 'first-publish' && resolution.requireAbsentRemoteBranch
        ? `--force-with-lease=refs/heads/${resolution.requireAbsentRemoteBranch}:`
        : '--force-with-lease'
      : null
    const args = [
      'push',
      ...(forceWithLeaseArg ? [forceWithLeaseArg] : []),
      '--set-upstream',
      '--end-of-options',
      ...(resolution.kind === 'target'
        ? [resolution.remote, resolution.refspec]
        : [resolution.remote ?? 'origin', 'HEAD'])
    ]
    await gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, options))
  } catch (error) {
    throw new Error(normalizeGitErrorMessage(error, 'push'))
  }
}

async function gitPullWithArgs(
  worktreePath: string,
  pullArgs: string[],
  pushTarget?: GitPushTarget,
  options: GitRuntimeOptions = {}
): Promise<GitPullResult> {
  // Pulling under any paused operation (including git am, which Git allows) would move HEAD mid-operation.
  const operation = await readOperationInProgress(worktreePath, options)
  if (operation) {
    throw new Error(`Finish or abort the ${operation} in progress before pulling.`)
  }
  const execPull = async (
    args: string[],
    ref?: [remote: string, branch: string]
  ): Promise<string> => {
    const pullRef = ref ? ['--end-of-options', ...ref] : []
    const { stderr } = await gitExecFileAsync(
      ['pull', ...args, ...pullRef],
      gitOptionsForWorktree(worktreePath, options)
    )
    return stderr
  }
  const runPull = async (effectiveArgs: string[]): Promise<string> => {
    if (pushTarget) {
      const target = await validateGitPushTarget(worktreePath, pushTarget, options)
      return execPull(effectiveArgs, [target.remoteName, target.branchName])
    }
    const upstream = await resolveEffectiveGitUpstream((args) =>
      gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, options))
    )
    if (upstream && !upstream.isConfiguredUpstream) {
      // Legacy worktrees may track origin/main; pull the effective branch shown by the UI.
      return execPull(effectiveArgs, [upstream.remoteName, upstream.branchName])
    }
    return execPull(effectiveArgs)
  }

  try {
    const pullStderr = await runPullWithDivergenceFallback(pullArgs, runPull)
    // An autoStash pull can land yet leave the reapplied edits conflicted, with Git exiting 0.
    // Why stderr only: stdout's diffstat lists file names that could match the message.
    return { autostashConflict: AUTOSTASH_REAPPLY_CONFLICT.test(pullStderr) }
  } catch (error) {
    throw new Error(normalizeGitErrorMessage(error, 'pull'))
  } finally {
    // Pull fetches and can create origin/<branch> for a branch with no upstream; drop cached upstream answers for this repo.
    await clearEffectiveUpstreamStatusCachesForWorktree(worktreePath, options)
  }
}

export async function gitPull(
  worktreePath: string,
  pushTarget?: GitPushTarget,
  options: GitRuntimeOptions = {}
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
        () =>
          runWithGitReadCacheInvalidation(() =>
            gitPullWithArgs(worktreePath, [], pushTarget, lifetime.options)
          ),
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
  options: GitRuntimeOptions = {}
): Promise<void> {
  // Pruning needs packed-refs.lock; wait for an idle pack's rewrite window rather than failing Fetch.
  postponeRepoRefMaintenance()
  const lifetime = trackGitOperationWriters(options)
  invalidateGitUpstreamStatusReads()
  try {
    await withRepoRefMaintenancePaused(
      'git-fetch',
      async () => {
        if (pushTarget) {
          const target = await validateGitPushTarget(worktreePath, pushTarget, options)
          const runtimeOptions = gitOptionsForWorktree(worktreePath, lifetime.options)
          await fetchForkRemoteWithStaleRefspecRepair(
            (args, cwd) => gitExecFileAsync(args, { ...runtimeOptions, cwd }),
            worktreePath,
            target.remoteName,
            () =>
              gitExecFileAsync(
                ['fetch', '--prune', '--end-of-options', target.remoteName],
                runtimeOptions
              ).then(() => undefined)
          )
          return
        }
        await gitExecFileAsync(
          ['fetch', '--prune'],
          gitOptionsForWorktree(worktreePath, lifetime.options)
        )
      },
      lifetime.waitForWriters
    )
  } catch (error) {
    throw new Error(normalizeGitErrorMessage(error, 'fetch'))
  } finally {
    // Sync reads upstream status right after fetch; always force a fresh patch-equivalence walk.
    invalidateGitUpstreamStatusReads()
    // Fetch can create origin/<branch> for a branch with no upstream; drop cached upstream answers for this repo.
    await clearEffectiveUpstreamStatusCachesForWorktree(worktreePath, options)
    // A status read still pending across Fetch may hold the old answer; later polls must start fresh.
    statusReadLeaseOwner.invalidate()
  }
}
