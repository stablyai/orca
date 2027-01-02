import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeHeadIdentity } from '#shared/worktree/types'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { onWorktreeScanGenerationBump } from '../../git/worktrees/catalog/worktree-scan-cache'
import { preserveFolderUpgradeWorktreePath } from './folder-upgrade-worktree-path'
import { resolveSelectedCheckoutCanonicalPath } from './project-realpath-identity'
import {
  notifyWorktreeCatalogHeadsPatched,
  patchMatchingCatalogEntries,
  type WorktreeCatalogObservation,
  type WorktreeCatalogFlightPlan,
  type WorktreeCatalogRequirement,
  type WorktreeCatalogRead,
  type WorktreeAdminProbeResult
} from './repo-worktree-catalog-observation'
export { onWorktreeCatalogHeadsPatched } from './repo-worktree-catalog-observation'
import {
  getLocalWorktreeScanGeneration,
  isLocalWorktreeScanGenerationCurrent,
  onLocalWorktreeScanGenerationForgotten,
  onWorktreeRouteInputsChanged
} from './local-worktree-scan-generation'
import { isLiveWorktreeCatalogRoute } from './repo-worktree-catalog-route'
import {
  type WorktreeCatalogPublication,
  acceptable,
  createDelayedFlight,
  isReusableFailure,
  MAX_TRAILING_FLIGHT_COOLDOWN_MS,
  publishCatalogObservation,
  recertify,
  releaseCatalogWitness,
  runCatalogScanFlight,
  trailingFlightCooldownMs,
  verify
} from './repo-worktree-catalog-verification'
import { onWslDiscoveryChanged } from '../../wsl/discovery/wsl-discovery-change'
import { getWorktreeAdminWatchCoverageToken } from '../../runtime/workspaces/catalog/worktree-scan-admin-budget'

type Flight = {
  promise: Promise<WorktreeCatalogObservation | null>
  cancelDelay?: () => void
}

type Entry = WorktreeCatalogPublication & {
  repoId: string
  hostId: string
  repoPath: string
  runtimeKey: string
  retired: boolean
  nextFlightAt: number
  flight: Flight | null
}

const entries = new Map<string, Entry>()
const liveEntryByRepoHost = new Map<string, Entry>()

onWorktreeScanGenerationBump((repoPath) => invalidateWorktreeCatalogForRepoPath(repoPath))
// Route-changing writes and WSL discovery answers retire obsolete owners even when no reader follows.
onWorktreeRouteInputsChanged(() => retireObsoleteWorktreeCatalogs())
onWslDiscoveryChanged(() => retireObsoleteWorktreeCatalogs())
onLocalWorktreeScanGenerationForgotten((repoId) => forgetWorktreeCatalogForRepo(repoId))
const entryByObservation = new WeakMap<WorktreeCatalogObservation, Entry>()

function repoHostKey(repoId: string, hostId: string): string {
  return `${repoId}\0${hostId}`
}

/** Owner identity: repo, host and the project runtime that runs Git (distro, selected Git, repair state). */
function entryKey(repoId: string, hostId: string, runtimeKey: string): string {
  return `${repoId}\0${hostId}\0${runtimeKey}`
}

function retireEntry(key: string, entry: Entry): void {
  entries.delete(key)
  const hostKey = repoHostKey(entry.repoId, entry.hostId)
  if (liveEntryByRepoHost.get(hostKey) === entry) {
    liveEntryByRepoHost.delete(hostKey)
  }
  entry.retired = true
  entry.revision += 1
  entry.flight?.cancelDelay?.()
  releaseCatalogWitness(entry.success)
}

export function forgetWorktreeCatalogForRepo(repoId: string): void {
  for (const [key, entry] of entries) {
    if (entry.repoId === repoId) {
      retireEntry(key, entry)
    }
  }
}

function isLive(entry: Entry): boolean {
  return !entry.retired && isLiveWorktreeCatalogRoute(entry.repoId, entry.hostId, entry)
}

/** The owner for a live route; only a live route may create it or retire the repo's other routes. */
function resolveEntry(repo: Repo, runtimeKey: string): Entry {
  const hostId = getRepoExecutionHostId(repo)
  const key = entryKey(repo.id, hostId, runtimeKey)
  const scope = entryKey(repo.id, hostId, '')
  for (const [candidateKey, candidate] of entries) {
    // One project runtime runs a repo's Git at a time; rows from another route are obsolete.
    if (
      candidateKey.startsWith(scope) &&
      (candidateKey !== key || !areWorktreePathsEqual(candidate.repoPath, repo.path))
    ) {
      retireEntry(candidateKey, candidate)
    }
  }
  let entry = entries.get(key)
  if (!entry) {
    entry = {
      repoId: repo.id,
      hostId,
      repoPath: repo.path,
      runtimeKey,
      revision: 0,
      retired: false,
      nextFlightAt: 0,
      success: null,
      failure: null,
      flight: null
    }
    entries.set(key, entry)
    liveEntryByRepoHost.set(repoHostKey(repo.id, hostId), entry)
  }
  return entry
}

function isCurrent(entry: Entry, observation: WorktreeCatalogObservation): boolean {
  return (
    observation.revision === entry.revision &&
    isLocalWorktreeScanGenerationCurrent(entry.repoId, observation.generation) &&
    isLive(entry)
  )
}

function startFlight(
  entry: Entry,
  repo: Repo,
  requirement: WorktreeCatalogRequirement,
  plan: WorktreeCatalogFlightPlan,
  pendingProbe: Promise<WorktreeAdminProbeResult> | null
): Flight {
  let flight!: Flight
  const clearFlight = (): void => {
    if (entry.flight === flight) {
      entry.flight = null
    }
  }
  const launch = (
    probeOverride: Promise<WorktreeAdminProbeResult> | null
  ): Promise<WorktreeCatalogObservation | null> => {
    if (!isLive(entry)) {
      clearFlight()
      return Promise.resolve(null)
    }
    // Capture before Git can yield so a concurrent mutation is never stamped as observed.
    const startedAt = Date.now()
    const watchCoverageToken = getWorktreeAdminWatchCoverageToken(entry.repoId)
    return runCatalogScanFlight({
      repoPath: repo.path,
      requirement,
      plan,
      probe: probeOverride ?? requirement.verifier?.probe() ?? null,
      witness: plan.captureWitness?.(),
      startedAt,
      watchCoverageToken,
      generation: getLocalWorktreeScanGeneration(entry.repoId),
      revision: entry.revision,
      normalizeRows: (worktrees) => preserveFolderUpgradeWorktreePath(repo, worktrees),
      resolveSelectedCheckoutCanonicalPath: (worktrees) =>
        isLive(entry)
          ? resolveSelectedCheckoutCanonicalPath(repo, worktrees)
          : Promise.resolve(undefined),
      onCompleted: (observation) => {
        const current = isCurrent(entry, observation)
        entry.nextFlightAt = current
          ? 0
          : observation.completedAt + trailingFlightCooldownMs(startedAt, observation.completedAt)
        entryByObservation.set(observation, entry)
        clearFlight()
        publishCatalogObservation(entry, observation, plan, isLive(entry), current)
      }
    }).catch((error) => {
      clearFlight()
      throw error
    })
  }

  const delayMs = Math.min(
    MAX_TRAILING_FLIGHT_COOLDOWN_MS,
    Math.max(0, entry.nextFlightAt - Date.now())
  )
  if (delayMs === 0) {
    flight = { promise: launch(pendingProbe) }
  } else {
    const delayed = createDelayedFlight(
      delayMs,
      () => {
        flight.cancelDelay = undefined
        return launch(null)
      },
      () => {
        flight.cancelDelay = undefined
        clearFlight()
      }
    )
    flight = {
      promise: delayed.promise.catch((error) => {
        clearFlight()
        throw error
      }),
      cancelDelay: delayed.cancelDelay
    }
  }
  entry.flight = flight
  return flight
}

/** The sole owner of a repo's raw worktree rows: readers state what they accept and share its one flight. */
export async function readWorktreeCatalog(
  repo: Repo,
  runtimeKey: string,
  requirement: WorktreeCatalogRequirement,
  plan: WorktreeCatalogFlightPlan
): Promise<WorktreeCatalogRead> {
  const hostId = getRepoExecutionHostId(repo)
  // A request admitted for a route the registration has since replaced runs no Git and retires nothing.
  if (!isLiveWorktreeCatalogRoute(repo.id, hostId, { repoPath: repo.path, runtimeKey })) {
    const known = entries.get(entryKey(repo.id, hostId, runtimeKey))?.success ?? null
    return { observation: known, superseded: true }
  }
  const entry = resolveEntry(repo, runtimeKey)
  let last: WorktreeCatalogObservation | null = null
  let outdatedAt = 0
  for (let flights = 0; flights < (requirement.overtakenFlights ?? 1); flights += 1) {
    const now = Date.now()
    const failure = entry.failure
    if (failure && isCurrent(entry, failure) && isReusableFailure(failure, requirement, now)) {
      return { observation: failure, superseded: false }
    }
    const success = entry.success
    outdatedAt = Math.max(outdatedAt, success?.outdatedAt ?? 0)
    let pendingProbe: Promise<WorktreeAdminProbeResult> | null = null
    if (success && isCurrent(entry, success) && success.startedAt >= outdatedAt) {
      if (!requirement.verifyNow && acceptable(success, requirement, now)) {
        return { observation: success, superseded: false }
      }
      const hygiene = requirement.needsHygieneClaim?.()
      // A hygiene reader joins a running flight; recertifying beside it could trail it with a second scan.
      if (requirement.verifier && !(hygiene && entry.flight)) {
        const stillCurrent = (): boolean => entry.success === success && isCurrent(entry, success)
        // Prune inputs re-arm hygiene in every repo at once; unchanged rows must not each cost a scan.
        const verification = hygiene
          ? await recertify(success, requirement.verifier, plan, now, stillCurrent)
          : await verify(success, requirement.verifier, now, requirement.verifyNow)
        if (verification.renew && stillCurrent()) {
          success[verification.renew] = Math.max(success[verification.renew] ?? 0, Date.now())
          return { observation: success, superseded: false }
        }
        pendingProbe = verification.renew ? null : verification.probe
      }
    }
    // A cleanup check must not join a sidebar flight that can reuse a pre-lock listing.
    if (!isLive(entry) || (requirement.verifyNow && entry.flight)) {
      break
    }
    // At most one flight per owner: a reader arriving after an invalidation waits for the
    // overtaken flight, then shares the single cooldown-spaced trailing flight.
    const flight = entry.flight ?? startFlight(entry, repo, requirement, plan, pendingProbe)
    const observed = await flight.promise
    if (!observed) {
      break
    }
    last = observed
    if (isCurrent(entry, last) && last.startedAt >= outdatedAt) {
      return { observation: last, superseded: false }
    }
  }
  return { observation: last ?? entry.success, superseded: true }
}

/** Last known observation, current or not, for last-known fallbacks and projections. */
export function peekWorktreeCatalog(
  repo: Repo,
  runtimeKey: string
): { observation: WorktreeCatalogObservation; current: boolean; latestScanFailed: boolean } | null {
  const entry = entries.get(entryKey(repo.id, getRepoExecutionHostId(repo), runtimeKey))
  const observation = entry?.success
  if (!entry || !observation || !areWorktreePathsEqual(entry.repoPath, repo.path)) {
    return null
  }
  return {
    observation,
    current: isCurrent(entry, observation),
    latestScanFailed: entry.failure !== null
  }
}

/** O(1) canonical path for a live route; stays warm across invalidations until retired. */
export function peekSelectedCheckoutCanonicalPath(
  repo: Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>
): string | undefined {
  const entry = liveEntryByRepoHost.get(repoHostKey(repo.id, getRepoExecutionHostId(repo)))
  const observation = entry?.success
  if (
    !entry ||
    !observation ||
    !isLive(entry) ||
    !areWorktreePathsEqual(entry.repoPath, repo.path)
  ) {
    return undefined
  }
  return observation.selectedCheckoutCanonicalPath
}

/** Destructive consumers recheck this after their own awaits, with the owner's own authority rules. */
export function isCurrentWorktreeCatalogObservation(
  observation: WorktreeCatalogObservation
): boolean {
  const entry = entryByObservation.get(observation)
  // A newer published success supersedes this one even when nothing invalidated the owner.
  return entry !== undefined && entry.success === observation && isCurrent(entry, observation)
}

export function isWorktreeCatalogEntryCurrent(observation: WorktreeCatalogObservation): boolean {
  const entry = entryByObservation.get(observation)
  return entry !== undefined && isCurrent(entry, observation)
}

/** Stops readers from reusing settled rows; joiners of an older flight follow the next one. */
export function invalidateWorktreeCatalogForRepo(repoId: string): boolean {
  let invalidated = false
  for (const entry of entries.values()) {
    if (entry.repoId === repoId) {
      entry.revision += 1
      invalidated = true
    }
  }
  return invalidated
}

/** Invalidates cached rows for head-only moves without bumping scan generation or pruning metadata. */
export function invalidateWorktreeCatalogHeadsForRepo(repoId: string): void {
  if (invalidateWorktreeCatalogForRepo(repoId)) {
    notifyWorktreeCatalogHeadsPatched(repoId)
  }
}

/** Only an actual client refresh can cover a pending rescan. Silent invalidations do not. */
export function markWorktreeCatalogRefreshAnnounced(repoId: string): void {
  for (const entry of entries.values()) {
    if (entry.repoId === repoId && entry.success && entry.success.revision !== entry.revision) {
      entry.announcedRevision = entry.revision
    }
  }
}

export function patchWorktreeCatalogHeads(
  repoId: string,
  changed: readonly WorktreeHeadIdentity[],
  fresh: readonly WorktreeHeadIdentity[] = []
): boolean {
  const heads = { changed, fresh }
  return patchMatchingCatalogEntries(entries.values(), repoId, heads, isLive, isCurrent, (e, p) =>
    entryByObservation.set(p, e)
  )
}

/** Git-layer mutations know only the path; every namespace listing it is stale. */
export function invalidateWorktreeCatalogForRepoPath(repoPath: string): void {
  for (const entry of entries.values()) {
    if (areWorktreePathsEqual(entry.repoPath, repoPath)) {
      entry.revision += 1
    }
  }
}

/** Drop owners whose repo, host, path or project runtime is no longer the live route. */
export function retireObsoleteWorktreeCatalogs(): void {
  for (const [key, entry] of entries) {
    if (!isLive(entry)) {
      retireEntry(key, entry)
    }
  }
}
