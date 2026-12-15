import {
  MERGE_RECONCILIATION_PULL_ARGS,
  normalizeGitErrorMessage,
  pullArgsSpecifyReconciliation,
  runPullWithDivergenceFallback
} from '../../../shared/git/remotes/git-remote-error'
import type { GitUpstreamStatus } from '../../../shared/git/status/git-status-types'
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
import { readOperationInProgress } from '../source-control/mutations/git-conflict-operation'
import { clearEffectiveUpstreamStatusCachesForWorktree } from '../source-control/upstream/effective-upstream-status-cache'
import type { UpstreamGitExecOptions } from '../source-control/upstream/diverged-upstream-probe'
import {
  getUpstreamStatus,
  invalidateGitUpstreamStatusReads
} from '../source-control/upstream/upstream'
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
      ...(resolution.kind === 'target'
        ? [resolution.remote, resolution.refspec]
        : [resolution.remote ?? 'origin', 'HEAD'])
    ]
    await gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, options))
  } catch (error) {
    throw new Error(normalizeGitErrorMessage(error, 'push'))
  }
}

function toExactUpstreamStatusOptions(options: GitRuntimeOptions): UpstreamGitExecOptions {
  return {
    ...(options.wslDistro ? { wslDistro: options.wslDistro } : {}),
    ...(options.admissionTier ? { admissionTier: options.admissionTier } : {}),
    divergedProbeMode: 'exact'
  }
}

async function isPullFfOnlyConfigured(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<boolean> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['config', '--get', 'pull.ff'],
      gitOptionsForWorktree(worktreePath, options)
    )
    return stdout.trim() === 'only'
  } catch {
    return false
  }
}

async function isPullRebaseConfigured(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<boolean> {
  const execOptions = gitOptionsForWorktree(worktreePath, options)
  let branchName = ''
  try {
    const { stdout } = await gitExecFileAsync(['symbolic-ref', '-q', 'HEAD'], execOptions)
    const ref = stdout.trim()
    branchName = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ''
  } catch {
    // Detached HEAD has no branch.<name>.rebase; fall back to pull.rebase.
  }
  const readRebaseBool = async (key: string): Promise<boolean | null> => {
    try {
      const { stdout } = await gitExecFileAsync(
        ['config', '--type=bool', '--get', key],
        execOptions
      )
      return stdout.trim() !== 'false'
    } catch (error) {
      // Exit 1 means unset; exit 128 covers non-bool modes (merges/interactive) and fails closed on config errors.
      if (error && typeof error === 'object' && 'code' in error && error.code === 1) {
        return null
      }
      return true
    }
  }
  if (branchName) {
    const branchRebase = await readRebaseBool(`branch.${branchName}.rebase`)
    if (branchRebase !== null) {
      return branchRebase
    }
  }
  return (await readRebaseBool('pull.rebase')) === true
}

function shouldMergePullForCollision(status: GitUpstreamStatus): boolean {
  return (
    status.hasUpstream &&
    status.ahead > 0 &&
    status.behind > 0 &&
    status.hasPatchIdCollision === true
  )
}

function shouldRefreshTrackingRefBeforePull(
  status: GitUpstreamStatus,
  hasPushTarget: boolean
): boolean {
  return (
    status.ahead > 0 ||
    (!status.hasUpstream && (hasPushTarget || status.hasConfiguredPushTarget === true))
  )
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
      const targetArgs = prune
        ? [...fetchArgs, target.remoteName]
        : [
            ...fetchArgs,
            target.remoteName,
            `+refs/heads/${target.branchName}:refs/remotes/${target.remoteName}/${target.branchName}`
          ]
      await fetchForkRemoteWithStaleRefspecRepair(
        (args, cwd) => gitExecFileAsync(args, { ...runtimeOptions, cwd }),
        worktreePath,
        target.remoteName,
        () => gitExecFileAsync(targetArgs, runtimeOptions).then(() => undefined)
      )
      return
    }
    await gitExecFileAsync(fetchArgs, gitOptionsForWorktree(worktreePath, options))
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
  mode: 'pull' | 'fast-forward',
  pushTarget?: GitPushTarget,
  options: GitRuntimeOptions = {}
): Promise<void> {
  // Pulling under any paused operation (including git am, which Git allows) would move HEAD mid-operation.
  const operation = await readOperationInProgress(worktreePath, options)
  if (operation) {
    throw new Error(`Finish or abort the ${operation} in progress before pulling.`)
  }
  const runPull = async (effectiveArgs: string[]): Promise<void> => {
    if (pushTarget) {
      const target = await validateGitPushTarget(worktreePath, pushTarget, options)
      await gitExecFileAsync(
        ['pull', ...effectiveArgs, target.remoteName, target.branchName],
        gitOptionsForWorktree(worktreePath, options)
      )
      return
    }
    const upstream = await resolveEffectiveGitUpstream((args) =>
      gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, options))
    )
    if (upstream && !upstream.isConfiguredUpstream) {
      // Legacy worktrees may track origin/main; pull the effective branch shown by the UI.
      await gitExecFileAsync(
        ['pull', ...effectiveArgs, upstream.remoteName, upstream.branchName],
        gitOptionsForWorktree(worktreePath, options)
      )
      return
    }

    await gitExecFileAsync(['pull', ...effectiveArgs], gitOptionsForWorktree(worktreePath, options))
  }

  try {
    let effectivePullArgs = pullArgs
    if (mode === 'pull' && !pullArgsSpecifyReconciliation(pullArgs)) {
      if (await isPullFfOnlyConfigured(worktreePath, options)) {
        // Explicit --no-rebase --ff-only prevents Git <2.34 from rebasing while keeping pull.ff=only intact on 2.34+.
        if (await isPullRebaseConfigured(worktreePath, options)) {
          effectivePullArgs = [...MERGE_RECONCILIATION_PULL_ARGS, '--ff-only', ...pullArgs]
        }
      } else if (await isPullRebaseConfigured(worktreePath, options)) {
        const upstreamOptions = toExactUpstreamStatusOptions(options)
        const initialStatus = await getUpstreamStatus(worktreePath, pushTarget, upstreamOptions)
        if (shouldMergePullForCollision(initialStatus)) {
          // Rebase skips commits sharing a whitespace-insensitive patch-id with upstream; merge keeps both via conflict flow.
          effectivePullArgs = [...MERGE_RECONCILIATION_PULL_ARGS, ...pullArgs]
        } else if (shouldRefreshTrackingRefBeforePull(initialStatus, pushTarget !== undefined)) {
          await runGitFetch(worktreePath, pushTarget, options, { prune: false })
          const refreshedStatus = await getUpstreamStatus(worktreePath, pushTarget, upstreamOptions)
          if (shouldMergePullForCollision(refreshedStatus)) {
            effectivePullArgs = [...MERGE_RECONCILIATION_PULL_ARGS, ...pullArgs]
          }
        }
      }
    }
    await runPullWithDivergenceFallback(effectivePullArgs, runPull)
  } catch (error) {
    throw new Error(
      normalizeGitErrorMessage(error, mode === 'fast-forward' ? 'fast-forward' : 'pull')
    )
  } finally {
    // Pull fetches and can create origin/<branch> for a branch with no upstream; drop cached upstream answers for this repo.
    await clearEffectiveUpstreamStatusCachesForWorktree(worktreePath, options)
  }
}

async function runLockedGitPull(
  worktreePath: string,
  mode: 'pull' | 'fast-forward',
  pushTarget: GitPushTarget | undefined,
  options: GitRuntimeOptions
): Promise<void> {
  const pullArgs = mode === 'fast-forward' ? ['--ff-only'] : []
  postponeRepoRefMaintenance()
  const lifetime = trackGitOperationWriters(options)
  await withRepoRefMaintenancePaused(
    mode === 'fast-forward' ? 'git-fast-forward' : 'git-pull',
    () =>
      runWithGitWorktreeOperationLock(
        worktreePath,
        options.signal,
        () =>
          runWithGitReadCacheInvalidation(() =>
            gitPullWithArgs(worktreePath, pullArgs, mode, pushTarget, lifetime.options)
          ),
        lifetime.waitForWriters
      ),
    lifetime.waitForWriters
  )
}

export async function gitPull(
  worktreePath: string,
  pushTarget?: GitPushTarget,
  options: GitRuntimeOptions = {}
): Promise<void> {
  // Respect the configured pull strategy and surface conflicts through the existing resolution flow.
  await runLockedGitPull(worktreePath, 'pull', pushTarget, options)
}

export async function gitFastForward(
  worktreePath: string,
  pushTarget?: GitPushTarget,
  options: GitRuntimeOptions = {}
): Promise<void> {
  await runLockedGitPull(worktreePath, 'fast-forward', pushTarget, options)
}

export async function gitFetch(
  worktreePath: string,
  pushTarget?: GitPushTarget,
  options: GitRuntimeOptions = {}
): Promise<void> {
  // Pruning needs packed-refs.lock; wait for an idle pack's rewrite window rather than failing Fetch.
  postponeRepoRefMaintenance()
  const lifetime = trackGitOperationWriters(options)
  try {
    await withRepoRefMaintenancePaused(
      'git-fetch',
      () => runGitFetch(worktreePath, pushTarget, lifetime.options, { prune: true }),
      lifetime.waitForWriters
    )
  } catch (error) {
    throw new Error(normalizeGitErrorMessage(error, 'fetch'))
  }
}
