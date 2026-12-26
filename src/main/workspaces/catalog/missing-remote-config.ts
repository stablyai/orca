import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { getRepoRoutingConnectionId } from '#shared/execution-host/execution-host'
import { resolveGitCommonDirectory } from '#shared/git/metadata/git-common-directory'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type { Repo } from '#shared/repository/repo-types'
import { fileStatSignature } from '../../filesystem/file-stat-signature'
import { hasLiveFullWindowOrFallback } from '../../host/full-window-broadcast-port'
import {
  BACKGROUND_WORKTREE_FS_PRIORITY,
  withBackgroundWorktreeFsSlot
} from '../../lib/worktree-background-fs-semaphore'
import { isWslMoveRepoBlocked } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import { wasWslDistroSeenRunningWithin } from '../../wsl/discovery/wsl-distro-seen-running'
import { isWslBackedPath } from '../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import {
  blockedWslDistroForPath,
  WSL_UNC_RUNNING_LEASE_MS,
  wslDistroForPath,
  wslStopTripwireForPath
} from '../../wsl/filesystem/wsl-unc-access-gate'
import {
  getRepoLocationKey,
  missingRemoteConfigs,
  type RemoteConfigStamp
} from './missing-remote-config-cache'

async function readStamp(path: string): Promise<RemoteConfigStamp> {
  const info = await stat(path, { bigint: true })
  return { path, signature: fileStatSignature(info) }
}

export function needsRemoteConfigStamp(repo: Repo): boolean {
  return (
    !repo.gitRemoteIdentity &&
    !getRepoRoutingConnectionId(repo) &&
    (!hasLiveFullWindowOrFallback(null) || isWslBackedPath(repo.path))
  )
}

// Capture before Git so a remote added before the first poll cannot become the baseline.
export async function readConfigBeforeProbe(
  repo: Repo,
  signal: AbortSignal
): Promise<RemoteConfigStamp | undefined> {
  const distro = wslDistroForPath(repo.path)
  if (distro && (await blockedWslDistroForPath(repo.path))) {
    return undefined
  }
  const beforeTouch = wslStopTripwireForPath(repo.path)
  const read = resolveGitCommonDirectory(repo.path, {
    signal,
    beforeTouch,
    wslDistro: distro ?? undefined
  }).then((common) => {
    if (!common || wslDistroForPath(common) !== distro) {
      return undefined
    }
    signal.throwIfAborted()
    beforeTouch()
    return readStamp(join(common, 'config'))
  })
  return withTimeout(read, 2_000, undefined)
}

const checking = new Set<string>()
let nextWslCheck = 0

async function configChanged(
  repo: Repo,
  previous: RemoteConfigStamp,
  signal: AbortSignal,
  batchStart: number
): Promise<boolean> {
  const distro = wslDistroForPath(previous.path)
  if (distro) {
    // Without recent guest output, require a running list started during this batch.
    const leaseMs = wasWslDistroSeenRunningWithin(distro, WSL_UNC_RUNNING_LEASE_MS)
      ? WSL_UNC_RUNNING_LEASE_MS
      : Math.min(WSL_UNC_RUNNING_LEASE_MS, performance.now() - batchStart)
    if (await blockedWslDistroForPath(previous.path, undefined, { leaseMs })) {
      return false
    }
  }
  if (
    signal.aborted ||
    isWslMoveRepoBlocked(repo) ||
    missingRemoteConfigs.get(getRepoLocationKey(repo)) !== previous
  ) {
    return false
  }
  return (await readStamp(previous.path)).signature !== previous.signature
}

/** Reuse folder discovery's tick. Only the config of a confirmed negative needs a stat. */
export function pollMissingRemoteConfigs(
  repos: Repo[],
  signal: AbortSignal,
  recheck: (id: string) => void
): boolean {
  if (!missingRemoteConfigs.size) {
    return false
  }
  let watching = false
  const start = performance.now()
  const canList = start >= nextWslCheck
  for (const repo of repos) {
    if (
      repo.gitRemoteIdentity !== null ||
      repo.kind === 'folder' ||
      getRepoRoutingConnectionId(repo)
    ) {
      continue
    }
    const key = getRepoLocationKey(repo)
    const previous = missingRemoteConfigs.get(key)
    if (!previous) {
      continue
    }
    watching = true
    if (checking.has(key) || isWslMoveRepoBlocked(repo)) {
      continue
    }
    const distro = wslDistroForPath(previous.path)
    if (distro && !wasWslDistroSeenRunningWithin(distro, WSL_UNC_RUNNING_LEASE_MS)) {
      if (!canList) {
        continue
      }
      nextWslCheck = start + WSL_UNC_RUNNING_LEASE_MS
    }
    checking.add(key)
    void withBackgroundWorktreeFsSlot(() => configChanged(repo, previous, signal, start), {
      priority: BACKGROUND_WORKTREE_FS_PRIORITY.background,
      scopeKey: repo.path,
      signal
    })
      .then((changed) => {
        if (changed && !signal.aborted && missingRemoteConfigs.get(key) === previous) {
          recheck(repo.id)
        }
      })
      .catch(() => {
        // An unreadable config is not evidence that a remote was added.
      })
      .finally(() => checking.delete(key))
  }
  return watching
}
