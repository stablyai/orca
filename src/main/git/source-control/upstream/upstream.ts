import { createHash } from 'node:crypto'
import { join } from 'node:path'
import {
  readGitConfigSnapshot,
  type GitConfigSnapshot
} from '../../../../shared/git/commands/git-config-snapshot-runner'
import { findEnclosingGitDir } from '../resolve-git-dir'
import { canProveUnchangedByStamp, readHostFilesStamp } from '../input-stamps/worktree-diff-stamp'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import type {
  EffectiveGitUpstream,
  GitCommandRunner
} from '../../../../shared/git/remotes/git-effective-upstream'
import type { GitUpstreamStatus } from '../../../../shared/git/status/git-status-types'
import type { GitPushTarget } from '../../../../shared/worktree/types'
import {
  isNoUpstreamError,
  normalizeGitErrorMessage
} from '../../../../shared/git/remotes/git-remote-error'
import { resolveGitUpstreamStatus } from '../../../../shared/git/remotes/git-effective-upstream'
import { getPublishTargetStatus } from '../../../../shared/git/remotes/git-publish-target-status'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { validateGitPushTarget } from '../../remotes/push-target-validation'
import { readFormerBranchTip } from './effective-upstream-status-probe'
import {
  hasCurrentCollisionFreeProbe,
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

// Compare effective routing across scopes without retaining credentials in the receipt.
function configDigest(config: GitConfigSnapshot): string {
  return createHash('sha256')
    .update(JSON.stringify([...config]))
    .digest('hex')
}

export async function syncFetchConfig(runGit: GitCommandRunner): Promise<string | undefined> {
  return readGitConfigSnapshot(runGit)
    .then(configDigest)
    .catch(() => undefined)
}

type SyncFetch = { startedAt: number; config: string; checked?: GitUpstreamStatus }
const syncFetches = new BoundedMap<string, SyncFetch>({ maxEntries: 64 })

function syncKey(path: string, options: UpstreamGitExecOptions): string {
  return JSON.stringify([options.wslDistro, path])
}

export function recordSyncFetch(
  path: string,
  options: UpstreamGitExecOptions,
  startedAt: number,
  config: string
): void {
  syncFetches.set(syncKey(path, options), { startedAt, config })
}

export async function canReuseSyncComparison(
  path: string,
  options: UpstreamGitExecOptions,
  runGit: GitCommandRunner,
  upstream: EffectiveGitUpstream | null
): Promise<boolean> {
  const key = syncKey(path, options)
  const fetch = syncFetches.get(key)
  syncFetches.delete(key)
  const checked = fetch?.checked
  if (
    !fetch ||
    Date.now() - fetch.startedAt > 30_000 ||
    !checked?.headOid ||
    !checked.upstreamOid ||
    !upstream?.isConfiguredUpstream ||
    !upstream.remoteName ||
    checked.upstreamName !== upstream.upstreamName
  ) {
    return false
  }
  // A checkout or config edit during Sync can redirect the implicit fetch.
  const dirs = await findEnclosingGitDir(path, options)
  if (!dirs) {
    return false
  }
  const stamp = await readHostFilesStamp([
    join(dirs.gitDir, 'HEAD'),
    join(dirs.commonDir, 'config'),
    join(dirs.gitDir, 'config.worktree')
  ])
  if (!stamp || !canProveUnchangedByStamp({ ...stamp, capturedAtMs: fetch.startedAt })) {
    return false
  }
  const { remoteName, branchName } = upstream
  try {
    const [config, { stdout }, current] = await Promise.all([
      readGitConfigSnapshot(runGit),
      runGit([
        'rev-parse',
        'HEAD^{commit}',
        `refs/remotes/${remoteName}/${branchName}^{commit}`,
        'FETCH_HEAD^{commit}',
        '--symbolic-full-name',
        'HEAD'
      ]),
      hasCurrentCollisionFreeProbe(path, options, checked.headOid, checked.upstreamOid)
    ])
    if (
      !current ||
      fetch.config !== configDigest(config) ||
      config.has('extensions.worktreeconfig') ||
      [...config.keys()].some((key) => key === 'include.path' || key.startsWith('includeif.'))
    ) {
      return false
    }
    const [head, tip, fetchedTip, branch] = stdout.trim().split(/\s+/)
    const only = (key: string, value: string) =>
      config.get(key)?.length === 1 && config.get(key)?.[0] === value
    return (
      head === checked.headOid &&
      tip === checked.upstreamOid &&
      tip === fetchedTip &&
      branch === `refs/heads/${branchName}` &&
      only(`branch.${branchName}.remote`, remoteName) &&
      only(`branch.${branchName}.merge`, `refs/heads/${branchName}`) &&
      only(`remote.${remoteName}.fetch`, `+refs/heads/*:refs/remotes/${remoteName}/*`)
    )
  } catch {
    return false
  }
}

export function invalidateGitUpstreamStatusReads(): void {
  syncFetches.clear()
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
    const { status, upstream, currentBranchName } = await resolveGitUpstreamStatus(
      runGit,
      (upstreamName) => probeDivergedUpstream(worktreePath, upstreamName, options)
    )
    const formerBranchTip =
      upstream &&
      currentBranchName &&
      (await readFormerBranchTip(runGit, worktreePath, currentBranchName, upstream, options))
    // Force Push leases on this tip, so it must be the one that was compared, not one fetched since.
    return formerBranchTip
      ? { ...status, formerBranchTip: status.upstreamOid ?? formerBranchTip }
      : status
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
        !pushTarget && options.divergedProbeMode !== 'fast' && syncFetches.size
          ? syncFetches.get(syncKey(worktreePath, options))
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
