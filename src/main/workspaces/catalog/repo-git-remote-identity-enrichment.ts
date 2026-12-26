import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RepoHostTarget } from '../../../shared/repository/repo-host-identity'
import { getStoredRepoExecutionHostId } from '../execution-host/repo-execution-host'
import { probeGitRemoteIdentity } from './repo-git-remote-identity'
import { getAutomaticGitHubIconRefresh } from './github-icon-refresh'
import { withGlabWebOrigin } from '../../gitlab/projects/glab-remote-web-origin'
import { getProjectRuntimeReadGitOptions } from '../execution-host/project-runtime-git-options'
import { isLocalGitRuntimeRouterInstalled } from '../../git/command-runner/host-routing/local-git-runtime-route'
import type { ProjectRuntimeResolutionStore } from '../execution-host/local-project-runtime-resolution'
import { isWslMoveRepoBlocked } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import { blockedWslDistroForPath, wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import {
  getRepoLocationKey,
  missingRemoteConfigs,
  NO_IDENTITY_RETRY_TTL_MS,
  pauseMissingRemoteConfig,
  rememberMissingRemoteConfig
} from './missing-remote-config-cache'
import { needsRemoteConfigStamp, readConfigBeforeProbe } from './missing-remote-config'

// Refresh renamed/transferred projects without probing on every list call.
const RESOLVED_IDENTITY_REFRESH_TTL_MS = 6 * 60 * 60 * 1000
// Avoid probing every resolved repo immediately after a restart.
const RESOLVED_IDENTITY_REFRESH_STARTUP_DELAY_MS = 5 * 60 * 1000
// Bound speculative probes so large repo lists do not stall a sweep.
const MAX_IDENTITY_REFRESHES_PER_SWEEP = 4

type RepoIdentityStore = ProjectRuntimeResolutionStore & {
  getRepos(): Repo[]
  getRepo?(id: string, hostId?: ExecutionHostId): Repo | undefined
  updateRepo(
    target: RepoHostTarget,
    updates: Pick<Partial<Repo>, 'gitRemoteIdentity' | 'repoIcon'>
  ): Repo | null
}

type EnrichmentOptions = {
  onChanged?: () => void
  /** Its Git config just changed, so an earlier "no remote" answer no longer holds. */
  recheckRepoId?: string
  retryConfigLocations?: ReadonlySet<string>
}

type InFlightProbe = {
  controller: AbortController
  promise: Promise<boolean>
  recheckRequested?: boolean
}

const inFlightProbesByLocation = new Map<string, InFlightProbe>()
const probeRetryAfterByLocation = new Map<string, number>()
// Use stable callback references: coalesced callers share notifications until all reruns settle.
const pendingChangeListeners = new Set<() => void>()
let sweepInFlight: Promise<void> | null = null
let rerunRequested = false

// Bare runtime stamps address files here; nested SSH targets belong to the peer.
function getRepoProbeHostId(repo: Repo): ExecutionHostId | null {
  const hostId = getStoredRepoExecutionHostId(repo)
  return hostId === LOCAL_EXECUTION_HOST_ID && getRepoSshConnectionId(repo) ? null : hostId
}

function getCurrentRepo(store: RepoIdentityStore, snapshot: Repo): Repo | undefined {
  const hostId = getRepoExecutionHostId(snapshot)
  const found = store.getRepo?.(snapshot.id, hostId)
  return found && getRepoExecutionHostId(found) === hostId
    ? found
    : store
        .getRepos()
        .find((repo) => repo.id === snapshot.id && getRepoExecutionHostId(repo) === hostId)
}

function isSameProbedRepo(snapshot: Repo, current: Repo | undefined): current is Repo {
  return (
    !!current &&
    current.kind !== 'folder' &&
    current.path === snapshot.path &&
    getRepoExecutionHostId(current) === getRepoExecutionHostId(snapshot)
  )
}

function shouldWriteProbedIdentity(current: Repo, probed: Repo['gitRemoteIdentity']): boolean {
  const existing = current.gitRemoteIdentity
  if (!existing) {
    // Repeated no-remote answers must not churn repo-list consumers.
    return !(probed === null && existing === null)
  }
  // Missing identities permit access; retain resolved identities when probes find nothing.
  return (
    !!probed &&
    (probed.canonicalKey !== existing.canonicalKey ||
      probed.webOrigin !== existing.webOrigin ||
      probed.remoteName !== existing.remoteName)
  )
}

function writeIdentity(
  store: RepoIdentityStore,
  snapshot: Repo,
  gitRemoteIdentity: Repo['gitRemoteIdentity']
): boolean {
  if (!getRepoProbeHostId(snapshot)) {
    return false
  }
  const current = getCurrentRepo(store, snapshot)
  if (!isSameProbedRepo(snapshot, current)) {
    return false
  }
  const writeRemote = shouldWriteProbedIdentity(current, gitRemoteIdentity)
  const icon = gitRemoteIdentity
    ? getAutomaticGitHubIconRefresh(current, gitRemoteIdentity)
    : undefined
  // Store writes match the row's stamp even when its files are probed locally.
  const update = (updates: Pick<Partial<Repo>, 'gitRemoteIdentity' | 'repoIcon'>): Repo | null => {
    return store.updateRepo(snapshot, updates)
  }
  if (icon) {
    return !!update({ ...(writeRemote ? { gitRemoteIdentity } : {}), repoIcon: icon })
  }
  return writeRemote && !!update({ gitRemoteIdentity })
}

async function enrichRepoGitRemoteIdentity(store: RepoIdentityStore, repo: Repo): Promise<boolean> {
  const hostId = getRepoProbeHostId(repo)
  // Leave no deadline so the first sweep after a move can retry.
  if (!hostId || isWslMoveRepoBlocked(repo)) {
    return false
  }
  const locationKey = getRepoLocationKey(repo)
  if ((probeRetryAfterByLocation.get(locationKey) ?? 0) > Date.now()) {
    return false
  }
  const inFlight = inFlightProbesByLocation.get(locationKey)
  if (inFlight) {
    return inFlight.promise
  }
  // Resolved repos on unreachable hosts need no frequent retries.
  const missTtlMs = repo.gitRemoteIdentity
    ? RESOLVED_IDENTITY_REFRESH_TTL_MS
    : NO_IDENTITY_RETRY_TTL_MS
  const controller = new AbortController()
  const resumeConfigWatch = pauseMissingRemoteConfig(locationKey)
  const promise = (async () => {
    // A local project's runtime may run its Git in a distro, whatever its path.
    const git = getProjectRuntimeReadGitOptions(store, repo)
    const stamp =
      hostId === LOCAL_EXECUTION_HOST_ID && needsRemoteConfigStamp(repo)
        ? await readConfigBeforeProbe(repo, controller.signal, git.wslDistro)
        : undefined
    // Git on a stopped distro's repo boots it; no deadline, so the next sweep retries once it runs.
    // Checked synchronously first so host repos keep probing without an extra await.
    if (
      wslDistroForPath(repo.path, git.wslDistro) &&
      (await blockedWslDistroForPath(repo.path, git.wslDistro))
    ) {
      return false
    }
    const result = await probeGitRemoteIdentity(repo.path, hostId, {
      signal: controller.signal,
      // Only the project-runtime Git router reads it, to wait for a stopped distro; main's sweep keeps its tier.
      ...(isLocalGitRuntimeRouterInstalled() ? { admissionTier: 'background' as const } : {}),
      ...git
    })
    const identity =
      result.status === 'resolved'
        ? await withGlabWebOrigin(result.identity, repo.gitRemoteIdentity, git)
        : null
    const recheckRequested = inFlightProbesByLocation.get(locationKey)?.recheckRequested
    // Publishing a superseded identity would exclude the repo from the queued sweep for six hours.
    if (controller.signal.aborted || (identity && recheckRequested)) {
      return false
    }
    if (isWslMoveRepoBlocked(repo)) {
      probeRetryAfterByLocation.delete(locationKey)
      return false
    }
    if (!identity) {
      if (!recheckRequested) {
        probeRetryAfterByLocation.set(locationKey, Date.now() + missTtlMs)
      }
      // Unreachable hosts leave identity pending; only a successful git read can settle no-remote.
      const changed = result.status === 'no-remote' && writeIdentity(store, repo, null)
      if (stamp && result.status === 'no-remote') {
        rememberMissingRemoteConfig(locationKey, stamp)
      }
      return changed
    }

    missingRemoteConfigs.delete(locationKey)
    probeRetryAfterByLocation.set(locationKey, Date.now() + RESOLVED_IDENTITY_REFRESH_TTL_MS)
    return writeIdentity(store, repo, identity)
  })().finally(() => {
    // Retirement may have replaced this entry while the probe was running.
    if (inFlightProbesByLocation.get(locationKey)?.controller === controller) {
      inFlightProbesByLocation.delete(locationKey)
      resumeConfigWatch?.(probeRetryAfterByLocation.get(locationKey))
    }
  })
  inFlightProbesByLocation.set(locationKey, { controller, promise })
  return promise
}

function isIdentityRefreshDue(repo: Repo, now: number): boolean {
  const locationKey = getRepoLocationKey(repo)
  const dueAt = probeRetryAfterByLocation.get(locationKey)
  if (dueAt === undefined) {
    probeRetryAfterByLocation.set(locationKey, now + RESOLVED_IDENTITY_REFRESH_STARTUP_DELAY_MS)
    return false
  }
  return dueAt <= now
}

// A row on an unreachable host can share the id; its hold stays.
function requestRechecks(allRepos: Repo[], repoId: string): boolean {
  const missing = allRepos.filter(
    (repo) =>
      repo.id === repoId &&
      repo.kind !== 'folder' &&
      !repo.gitRemoteIdentity &&
      getRepoProbeHostId(repo) === LOCAL_EXECUTION_HOST_ID
  )
  for (const key of missing.map(getRepoLocationKey)) {
    probeRetryAfterByLocation.delete(key)
    const active = inFlightProbesByLocation.get(key)
    if (active) {
      active.recheckRequested = true
    }
  }
  return missing.length > 0
}

function retireRemovedLocations(repos: Repo[]): void {
  const liveKeys = new Set(repos.filter((repo) => repo.kind !== 'folder').map(getRepoLocationKey))
  // A wedged probe may never reach finally; retire it before this location can be re-added.
  for (const locationKey of [
    ...probeRetryAfterByLocation.keys(),
    ...missingRemoteConfigs.keys(),
    ...inFlightProbesByLocation.keys()
  ]) {
    if (!liveKeys.has(locationKey)) {
      missingRemoteConfigs.delete(locationKey)
      probeRetryAfterByLocation.delete(locationKey)
      inFlightProbesByLocation.get(locationKey)?.controller.abort()
      inFlightProbesByLocation.delete(locationKey)
    }
  }
}

function listProbeableRepos(store: RepoIdentityStore): Repo[] {
  return store
    .getRepos()
    .filter((repo) => repo.kind !== 'folder' && getRepoProbeHostId(repo) !== null)
}

function selectEnrichmentCandidates(store: RepoIdentityStore, retry?: ReadonlySet<string>): Repo[] {
  const now = Date.now()
  const repos = listProbeableRepos(store)
  if (retry) {
    return repos.filter(
      (repo) => repo.gitRemoteIdentity === null && retry.has(getRepoLocationKey(repo))
    )
  }
  // Retry settled null markers: repos can gain remotes later.
  const candidates = repos.filter((repo) => !repo.gitRemoteIdentity)
  let refreshes = 0
  for (const repo of repos) {
    if (refreshes >= MAX_IDENTITY_REFRESHES_PER_SWEEP) {
      break
    }
    if (repo.gitRemoteIdentity && isIdentityRefreshDue(repo, now)) {
      candidates.push(repo)
      refreshes += 1
    }
  }
  return candidates
}

async function runSweep(store: RepoIdentityStore, options: EnrichmentOptions): Promise<void> {
  let changed = false
  for (const repo of selectEnrichmentCandidates(store, options.retryConfigLocations)) {
    // Snapshot the probed location so store mutations cannot bypass stale-write checks.
    if (await enrichRepoGitRemoteIdentity(store, { ...repo })) {
      changed = true
    }
  }
  if (changed) {
    for (const listener of pendingChangeListeners) {
      listener()
    }
  }
}

/** Runs a sweep only when a resolved identity is due, so repeated window focus stays free of probes. */
export function refreshDueRepoGitRemoteIdentities(
  store: RepoIdentityStore,
  onChanged: () => void
): void {
  const now = Date.now()
  const repos = listProbeableRepos(store)
  if (repos.some((repo) => repo.gitRemoteIdentity && isIdentityRefreshDue(repo, now))) {
    enrichMissingRepoGitRemoteIdentities(store, { onChanged })
  }
}

export function enrichMissingRepoGitRemoteIdentities(
  store: RepoIdentityStore,
  options: EnrichmentOptions = {}
): void {
  if (options.recheckRepoId && !requestRechecks(store.getRepos(), options.recheckRepoId)) {
    return
  }
  // Retire even during a stuck sweep so removed repos do not retain probes.
  try {
    retireRemovedLocations(store.getRepos())
  } catch (error: unknown) {
    console.error('[repo-identity] Failed to retire removed repo locations:', error)
  }
  if (options.onChanged) {
    pendingChangeListeners.add(options.onChanged)
  }
  if (sweepInFlight) {
    // A repo added mid-pass needs a follow-up without stacking whole sweeps.
    rerunRequested ||= !options.retryConfigLocations
    return
  }
  sweepInFlight = runSweep(store, options)
    .catch((error: unknown) => {
      console.error('[repo-identity] Failed to enrich git remote identities:', error)
    })
    .finally(() => {
      sweepInFlight = null
      if (rerunRequested) {
        rerunRequested = false
        enrichMissingRepoGitRemoteIdentities(store)
      } else {
        // Coalesced callers still need notifications from queued reruns.
        pendingChangeListeners.clear()
      }
    })
}
