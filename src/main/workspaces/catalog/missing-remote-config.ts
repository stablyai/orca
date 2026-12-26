import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { getRepoRoutingConnectionId } from '#shared/execution-host/execution-host'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { resolveGitCommonDirectory } from '#shared/git/metadata/git-common-directory'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import type { Repo } from '#shared/repository/repo-types'
import { fileStatSignature } from '../../filesystem/file-stat-signature'
import { hasLiveFullWindowOrFallback } from '../../host/full-window-broadcast-port'
import {
  BACKGROUND_WORKTREE_FS_CONCURRENCY,
  BACKGROUND_WORKTREE_FS_PRIORITY,
  BACKGROUND_WORKTREE_FS_STALL_RELEASE_MS,
  withBackgroundWorktreeFsSlot
} from '../../lib/worktree-background-fs-semaphore'
import { isWslMoveRepoBlocked } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import { wasWslDistroSeenRunningWithin } from '../../wsl/discovery/wsl-distro-seen-running'
import {
  isWslBackedPath,
  isWslMappedDriveHeld,
  wslMappedDriveDistroForPath,
  wslMappedDriveLastKnownShare
} from '../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import {
  blockedWslDistroForPath,
  WSL_UNC_RUNNING_LEASE_MS,
  wslDistroForPath,
  wslDistrosForPath,
  wslStopTripwireForPath
} from '../../wsl/filesystem/wsl-unc-access-gate'
import type { ProjectRuntimeResolutionStore } from '../execution-host/local-project-runtime-resolution'
import { indexProjectRuntimeReadGitOptions } from '../execution-host/project-runtime-git-options'
import {
  getRepoLocationKey,
  isConfigWatchPaused,
  missingRemoteConfigs,
  NO_IDENTITY_RETRY_TTL_MS,
  type RemoteConfigStamp,
  type WatchedConfig
} from './missing-remote-config-cache'

async function readStamp(path: string): Promise<RemoteConfigStamp> {
  const info = await stat(path, { bigint: true })
  return { path, signature: fileStatSignature(info) }
}

// Leave the shared queue's early stall release available to unrelated worktree scans.
const configReads = new PrioritySemaphore(BACKGROUND_WORKTREE_FS_CONCURRENCY)
const occupied = new Map<() => void, { key: string; since: number }>()

function stalledConfigReads(): Set<string> | undefined {
  if (occupied.size < BACKGROUND_WORKTREE_FS_CONCURRENCY) {
    return
  }
  const reads = [...occupied.values()]
  const cutoff = performance.now() - BACKGROUND_WORKTREE_FS_STALL_RELEASE_MS
  return reads.every((read) => read.since <= cutoff)
    ? new Set(reads.map((read) => read.key))
    : undefined
}

async function withConfigSlot<T>(
  read: () => Promise<T>,
  repo: Repo,
  signal: AbortSignal
): Promise<T> {
  const priority = BACKGROUND_WORKTREE_FS_PRIORITY.background
  const release = await configReads.acquire(priority, signal)
  occupied.set(release, { key: getRepoLocationKey(repo), since: performance.now() })
  return withBackgroundWorktreeFsSlot(read, {
    priority,
    scopeKey: repo.path,
    boundStallReleases: true,
    signal
  }).finally(() => {
    occupied.delete(release)
    release()
  })
}

export function needsRemoteConfigStamp(repo: Repo): boolean {
  return (
    !repo.gitRemoteIdentity &&
    !getRepoRoutingConnectionId(repo) &&
    (!hasLiveFullWindowOrFallback(null) || isWslBackedPath(repo.path))
  )
}

// A Git pointer must not opt background reads into a different drive or a network share.
function canReadMetadata(repo: Repo, path: string, distro: string | null): boolean {
  if (process.platform !== 'win32') {
    return true
  }
  if (distro) {
    return (parseWslUncPath(path)?.distro ?? wslMappedDriveDistroForPath(path)) === distro
  }
  const drive = /^([a-z]):[\\/]/i.exec(repo.path)?.[1]
  return (
    !!drive &&
    /^[a-z]:[\\/]/i.test(path) &&
    path[0].toUpperCase() === drive.toUpperCase() &&
    !isWslMappedDriveHeld(path) &&
    !wslMappedDriveLastKnownShare(drive)?.share
  )
}

// Capture before Git so a remote added before the first poll cannot become the baseline.
export function readConfigBeforeProbe(
  repo: Repo,
  signal: AbortSignal,
  gitDistro?: string
): Promise<RemoteConfigStamp | 'busy' | undefined> {
  if (!canReadMetadata(repo, repo.path, wslDistroForPath(repo.path))) {
    return Promise.resolve(undefined)
  }
  if (stalledConfigReads()) {
    return Promise.resolve('busy')
  }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(2_000)])
  let started = false
  const read = withConfigSlot(
    async () => {
      started = true
      const distro = wslDistroForPath(repo.path)
      if ((distro || gitDistro) && (await blockedWslDistroForPath(repo.path, gitDistro))) {
        return undefined
      }
      const checkDistro = wslStopTripwireForPath(repo.path, gitDistro)
      const beforeTouch = (path = repo.path): void => {
        deadline.throwIfAborted()
        checkDistro()
        if (!canReadMetadata(repo, path, distro)) {
          throw new Error('Git metadata points outside the checked filesystem')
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
  return waitForPromiseWithSignal(read, deadline).catch(() =>
    !started && deadline.aborted && !signal.aborted ? 'busy' : undefined
  )
}

// A poll waiting for capacity must observe a runtime change on the next tick.
const checking = new Map<string, string | undefined>()
let nextWslCheck = 0

async function configChanged(
  repo: Repo,
  previous: WatchedConfig,
  signal: AbortSignal,
  batchStart: number
): Promise<boolean> {
  const key = getRepoLocationKey(repo)
  const gitDistro = checking.get(key)
  const { stamp } = previous
  const distro = wslDistroForPath(repo.path)
  const distros = wslDistrosForPath(repo.path, gitDistro)
  if (distros.length) {
    // Without recent guest output, require a running list started during this batch.
    const leaseMs = distros.every(recentlyRunning)
      ? WSL_UNC_RUNNING_LEASE_MS
      : Math.min(WSL_UNC_RUNNING_LEASE_MS, performance.now() - batchStart)
    if (await blockedWslDistroForPath(repo.path, gitDistro, { leaseMs })) {
      return false
    }
  }
  if (
    signal.aborted ||
    isWslMoveRepoBlocked(repo) ||
    stamp === 'busy' ||
    checking.get(key) !== gitDistro ||
    !canReadMetadata(repo, stamp.path, distro) ||
    missingRemoteConfigs.get(key) !== previous
  ) {
    return false
  }
  return (await readStamp(stamp.path)).signature !== stamp.signature
}

function recentlyRunning(distro: string): boolean {
  return wasWslDistroSeenRunningWithin(distro, WSL_UNC_RUNNING_LEASE_MS)
}

/** Reuse folder discovery's tick. Only the config of a confirmed negative needs a stat. */
export function pollMissingRemoteConfigs(
  repos: Repo[],
  signal: AbortSignal,
  store: ProjectRuntimeResolutionStore,
  recheck: (
    request: { recheckRepoId: string } | { retryConfigLocations: ReadonlySet<string> }
  ) => void
): boolean {
  if (!missingRemoteConfigs.size) {
    return false
  }
  let watching = false
  const retry = new Set<string>()
  const stalled = stalledConfigReads()
  const start = performance.now()
  const canList = start >= nextWslCheck
  const runtimeGit = indexProjectRuntimeReadGitOptions(store, repos)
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
    if (isConfigWatchPaused(previous) || isWslMoveRepoBlocked(repo)) {
      continue
    }
    const gitDistro = runtimeGit?.get(repo)?.wslDistro
    if (checking.has(key)) {
      checking.set(key, gitDistro)
    }
    const { stamp } = previous
    if (stalled || stamp === 'busy') {
      // Keep native reads charged. Retry only other confirmed misses at the normal Git cadence.
      if (
        !stalled?.has(key) &&
        Date.now() >= previous.fallbackAt &&
        canReadMetadata(
          repo,
          stamp === 'busy' ? repo.path : stamp.path,
          wslDistroForPath(repo.path)
        )
      ) {
        previous.fallbackAt = Date.now() + NO_IDENTITY_RETRY_TTL_MS
        retry.add(key)
      }
      continue
    }
    if (checking.has(key)) {
      continue
    }
    if (!wslDistrosForPath(repo.path, gitDistro).every(recentlyRunning)) {
      if (!canList) {
        continue
      }
      nextWslCheck = start + WSL_UNC_RUNNING_LEASE_MS
    }
    checking.set(key, gitDistro)
    void withConfigSlot(() => configChanged(repo, previous, signal, start), repo, signal)
      .then((changed) => {
        if (changed && !signal.aborted && missingRemoteConfigs.get(key) === previous) {
          recheck({ recheckRepoId: repo.id })
        }
      })
      .catch(() => {
        // An unreadable config is not evidence that a remote was added.
      })
      .finally(() => checking.delete(key))
  }
  if (retry.size && !signal.aborted) {
    recheck({ retryConfigLocations: retry })
  }
  return watching
}
