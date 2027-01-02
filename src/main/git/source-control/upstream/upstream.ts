import type { GitCommandRunner } from '#shared/git/remotes/git-effective-upstream'
import type { GitUpstreamStatus } from '#shared/git/status/git-status-types'
import type { GitPushTarget } from '#shared/worktree/types'
import { isNoUpstreamError, normalizeGitErrorMessage } from '#shared/git/remotes/git-remote-error'
import { getEffectiveGitUpstreamStatus } from '#shared/git/remotes/git-effective-upstream'
import { getPublishTargetStatus } from '#shared/git/remotes/git-publish-target-status'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { validateGitPushTarget } from '../../remotes/push-target-validation'
import { readFormerBranchTip } from './effective-upstream-status-probe'
import {
  invalidateDivergedUpstreamProbes,
  probeDivergedUpstream,
  toUpstreamGitExecOptions,
  type UpstreamGitExecOptions
} from './diverged-upstream-probe'
import { nativeAndWslGitUpstreamStatusReadOwner } from './git-upstream-status-read-owner'
import {
  clearPushTargetStatusCache,
  clearPushTargetStatusCacheForWorktrees,
  readCachedOrProbePushTargetStatus
} from './push-target-status-cache'

export { clearPushTargetStatusCache, clearPushTargetStatusCacheForWorktrees }

export function invalidateGitUpstreamStatusReads(): void {
  clearPushTargetStatusCache()
  invalidateDivergedUpstreamProbes()
  nativeAndWslGitUpstreamStatusReadOwner.invalidate()
}

export function readPushTargetStatusForGitStatus(
  worktreePath: string,
  head: string | undefined,
  pushTarget: GitPushTarget,
  options: UpstreamGitExecOptions & { bypassCache?: boolean } = {}
): Promise<GitUpstreamStatus> {
  return readCachedOrProbePushTargetStatus(worktreePath, head, pushTarget, options, () =>
    getUpstreamStatus(worktreePath, pushTarget, {
      wslDistro: options.wslDistro,
      admissionTier: options.admissionTier,
      divergedProbeMode: options.divergedProbeMode ?? 'fast'
    })
  )
}

async function readUpstreamStatus(
  worktreePath: string,
  pushTarget?: GitPushTarget,
  options: UpstreamGitExecOptions = {}
): Promise<GitUpstreamStatus> {
  const runGit: GitCommandRunner = (args) =>
    gitExecFileAsync(args, toUpstreamGitExecOptions(worktreePath, options))
  try {
    // A branch's former name is its own upstream, whose status also says whether that still holds.
    if (pushTarget && !pushTarget.formerBranchTip) {
      const target = await validateGitPushTarget(worktreePath, pushTarget, options)
      return await getPublishTargetStatus(runGit, target, (upstreamName) =>
        probeDivergedUpstream(worktreePath, upstreamName, options)
      )
    }
    return await getEffectiveGitUpstreamStatus(
      runGit,
      (upstreamName) => probeDivergedUpstream(worktreePath, upstreamName, options),
      (git, branchName, upstream) =>
        readFormerBranchTip(git, worktreePath, branchName, upstream, options)
    )
  } catch (error) {
    // Suppress only proven no-upstream errors; auth, corruption and unavailable repos must surface.
    if (isNoUpstreamError(error)) {
      return {
        hasUpstream: false,
        ahead: 0,
        behind: 0
      }
    }
    // Normalize before IPC so renderer errors omit subprocess preambles and local paths.
    throw new Error(normalizeGitErrorMessage(error, 'upstream'))
  }
}

export function getUpstreamStatus(
  worktreePath: string,
  pushTarget?: GitPushTarget,
  options: UpstreamGitExecOptions = {}
): Promise<GitUpstreamStatus> {
  const executionIdentity = options.wslDistro
    ? ({ kind: 'wsl', distro: options.wslDistro } as const)
    : ({ kind: 'native' } as const)
  return nativeAndWslGitUpstreamStatusReadOwner.read(
    executionIdentity,
    worktreePath,
    pushTarget,
    () => readUpstreamStatus(worktreePath, pushTarget, options),
    options.divergedProbeMode ?? 'exact'
  )
}
