import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { getRepoRoutingConnectionId } from '#shared/execution-host/execution-host'
import { resolveGitCommonDirectory } from '#shared/git/metadata/git-common-directory'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import type { Repo } from '#shared/repository/repo-types'
import { fileStatSignature } from '../../filesystem/file-stat-signature'
import { hasLiveFullWindowOrFallback } from '../../host/full-window-broadcast-port'
import {
  BACKGROUND_WORKTREE_FS_CONCURRENCY,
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
  isConfigWatchPaused,
  missingRemoteConfigs,
  type RemoteConfigStamp
} from './missing-remote-config-cache'

async function readStamp(path: string): Promise<RemoteConfigStamp> {
  const info = await stat(path, { bigint: true })
  return { path, signature: fileStatSignature(info) }
}

// Leave the shared queue's early stall release available to unrelated worktree scans.
const configReads = new PrioritySemaphore(BACKGROUND_WORKTREE_FS_CONCURRENCY)

async function withConfigSlot<T>(
  read: () => Promise<T>,
  repo: Repo,
  signal: AbortSignal
): Promise<T> {
  const priority = BACKGROUND_WORKTREE_FS_PRIORITY.background
  const release = await configReads.acquire(priority, signal)
  return withBackgroundWorktreeFsSlot(read, {
    priority,
    scopeKey: repo.path,
    boundStallReleases: true,
    signal
  }).finally(release)
}

export function needsRemoteConfigStamp(repo: Repo): boolean {
  return (
    !repo.gitRemoteIdentity &&
    !getRepoRoutingConnectionId(repo) &&
    (!hasLiveFullWindowOrFallback(null) || isWslBackedPath(repo.path))
  )
}

// Capture before Git so a remote added before the first poll cannot become the baseline.
export function readConfigBeforeProbe(
  repo: Repo,
  signal: AbortSignal
): Promise<RemoteConfigStamp | undefined> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(2_000)])
  const read = withConfigSlot(
    async () => {
      const distro = wslDistroForPath(repo.path)
      if (distro && (await blockedWslDistroForPath(repo.path))) {
        return undefined
      }
      const checkDistro = wslStopTripwireForPath(repo.path)
      const beforeTouch = (path = repo.path): void => {
        deadline.throwIfAborted()
        checkDistro()
        if (wslDistroForPath(path) !== distro) {
          throw new Error('Git metadata points outside the checked WSL distro')
        }
      }
      const common = await resolveGitCommonDirectory(repo.path, {
        beforeTouch,
        wslDistro: distro ?? undefined
      })
      if (!common) {
        return undefined
      }
      const config = join(common, 'config')
      beforeTouch(config)
      return readStamp(config)
    },
    repo,
    deadline
  )
  // Stop waiting at the deadline, but keep any native read charged to its slot until it settles.
  return waitForPromiseWithSignal(read, deadline).catch(() => undefined)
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
    if (checking.has(key) || isConfigWatchPaused(previous) || isWslMoveRepoBlocked(repo)) {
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
    void withConfigSlot(() => configChanged(repo, previous, signal, start), repo, signal)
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
