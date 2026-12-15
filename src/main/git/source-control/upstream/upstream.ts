import { BoundedMap } from '../../../../shared/collections/bounded-map'
import type { GitCommandRunner } from '../../../../shared/git/remotes/git-effective-upstream'
import type { GitUpstreamStatus } from '../../../../shared/git/status/git-status-types'
import type { GitPushTarget } from '../../../../shared/worktree/types'
import {
  isNoUpstreamError,
  normalizeGitErrorMessage
} from '../../../../shared/git/remotes/git-remote-error'
import { getEffectiveGitUpstreamStatus } from '../../../../shared/git/remotes/git-effective-upstream'
import { getPublishTargetStatus } from '../../../../shared/git/remotes/git-publish-target-status'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { validateGitPushTarget } from '../../remotes/push-target-validation'
import {
  invalidateDivergedUpstreamProbes,
  probeDivergedUpstream,
  toUpstreamGitExecOptions,
  type UpstreamGitExecOptions
} from './diverged-upstream-probe'
import { nativeAndWslGitUpstreamStatusReadOwner } from './git-upstream-status-read-owner'

type SyncFetch = { at: number; checked?: GitUpstreamStatus }
const syncFetches = new BoundedMap<string, SyncFetch>({ maxEntries: 64 })

function syncKey(
  path: string,
  target: GitPushTarget | undefined,
  options: UpstreamGitExecOptions
): string {
  return JSON.stringify([options.wslDistro, path, target?.remoteName, target?.branchName])
}

export function recordSyncFetch(
  path: string,
  target: GitPushTarget | undefined,
  options: UpstreamGitExecOptions
): void {
  syncFetches.set(syncKey(path, target, options), { at: Date.now() })
}

export async function takeSyncFetch(
  path: string,
  target: GitPushTarget | undefined,
  options: UpstreamGitExecOptions,
  runGit: GitCommandRunner
): Promise<SyncFetch | undefined> {
  const key = syncKey(path, target, options)
  const fetch = syncFetches.get(key)
  syncFetches.delete(key)
  if (!fetch || Date.now() - fetch.at > 30_000) {
    return undefined
  }
  if (target) {
    // A narrow or negative refspec can leave an existing target stale after fetch --prune.
    const config = await runGit(['config', '--get-all', `remote.${target.remoteName}.fetch`]).catch(
      () => null
    )
    if (config?.stdout.trim() !== `+refs/heads/*:refs/remotes/${target.remoteName}/*`) {
      return undefined
    }
  }
  return fetch
}

export function invalidateGitUpstreamStatusReads(): void {
  syncFetches.clear()
  invalidateDivergedUpstreamProbes()
  nativeAndWslGitUpstreamStatusReadOwner.invalidate()
}

async function readUpstreamStatus(
  worktreePath: string,
  pushTarget?: GitPushTarget,
  options: UpstreamGitExecOptions = {}
): Promise<GitUpstreamStatus> {
  try {
    if (pushTarget) {
      const target = await validateGitPushTarget(worktreePath, pushTarget, options)
      return await getPublishTargetStatus(
        (args) => gitExecFileAsync(args, toUpstreamGitExecOptions(worktreePath, options)),
        target,
        (upstreamName) => probeDivergedUpstream(worktreePath, upstreamName, options)
      )
    }
    return await getEffectiveGitUpstreamStatus(
      (args) => gitExecFileAsync(args, toUpstreamGitExecOptions(worktreePath, options)),
      (upstreamName) => probeDivergedUpstream(worktreePath, upstreamName, options)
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
    async () => {
      const fetch =
        options.divergedProbeMode !== 'fast' && syncFetches.size
          ? syncFetches.get(syncKey(worktreePath, pushTarget, options))
          : undefined
      const status = await readUpstreamStatus(worktreePath, pushTarget, options)
      if (
        fetch &&
        status.behindCommitsArePatchEquivalent !== undefined &&
        !status.hasPatchIdCollision
      ) {
        fetch.checked = status
      }
      return status
    },
    options.divergedProbeMode ?? 'exact'
  )
}
