import { join } from 'node:path'
import type { DivergedUpstreamProbe } from '../../../../shared/git/remotes/git-upstream-status'
import { findEnclosingGitDir } from '../resolve-git-dir'
import { canProveUnchangedByStamp, readHostFilesStamp } from '../input-stamps/worktree-diff-stamp'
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

type SyncFetch = { startedAt: number; at: number; checked?: GitUpstreamStatus }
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
  options: UpstreamGitExecOptions,
  startedAt: number
): void {
  syncFetches.set(syncKey(path, target, options), { startedAt, at: Date.now() })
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
  // A checkout or remote change can redirect implicit fetch before Pull takes its lock.
  const dirs = await findEnclosingGitDir(path, options)
  if (!dirs) {
    return undefined
  }
  const stamp = await readHostFilesStamp([
    join(dirs.gitDir, 'HEAD'),
    join(dirs.commonDir, 'config'),
    join(dirs.gitDir, 'config.worktree')
  ])
  if (!stamp || !canProveUnchangedByStamp({ ...stamp, capturedAtMs: fetch.startedAt })) {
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

export function invalidateGitUpstreamStatusReads(
  worktreePath?: string,
  options: UpstreamGitExecOptions = {},
  target?: GitPushTarget
): void {
  if (worktreePath) {
    syncFetches.delete(syncKey(worktreePath, target, options))
  } else {
    syncFetches.clear()
  }
  invalidateDivergedUpstreamProbes()
  nativeAndWslGitUpstreamStatusReadOwner.invalidate()
}

// An inconclusive poll is harmless, but rebasing without a verdict could drop a local commit.
export async function probePullDivergence(
  worktreePath: string,
  upstreamName: string,
  options: UpstreamGitExecOptions
): Promise<DivergedUpstreamProbe> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await probeDivergedUpstream(worktreePath, upstreamName, options)
    if (
      result.hasPatchIdCollision ||
      (result.headOid && result.upstreamOid && result.behindCommitsArePatchEquivalent !== undefined)
    ) {
      return result
    }
  }
  throw new Error('Could not compare local and upstream commits safely. Retry Pull.')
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
