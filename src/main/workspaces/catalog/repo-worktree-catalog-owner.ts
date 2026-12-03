import type { Repo } from '../../../shared/repository/repo-types'
import type { WorktreeHeadIdentity } from '../../../shared/worktree/types'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { onWorktreeScanGenerationBump } from '../../git/worktrees/catalog/worktree-scan-cache'
import { preserveFolderUpgradeWorktreePath } from './folder-upgrade-worktree-path'
import {
  onWorktreeCatalogHeadsPatched,
  patchMatchingCatalogEntries,
  type WorktreeCatalogOutcome,
  type WorktreeCatalogObservation,
  type WorktreeCatalogFlightPlan,
  type WorktreeCatalogRequirement,
  type WorktreeCatalogRead,
  type WorktreeAdminProbeResult
} from './repo-worktree-catalog-observation'
export { onWorktreeCatalogHeadsPatched }
import {
  getLocalWorktreeScanGeneration,
  isLocalWorktreeScanGenerationCurrent,
  onWorktreeRouteInputsChanged
} from './local-worktree-scan-generation'
import { isLiveWorktreeCatalogRoute } from './repo-worktree-catalog-route'
import { verify } from './repo-worktree-catalog-verification'
import { onWslDiscoveryChanged } from '../../wsl/discovery/wsl-discovery-change'
import { isUnavailableWorktreeCatalogRoot } from './worktree-catalog-scan-availability'

type Flight = {
  revision: number
  promise: Promise<WorktreeCatalogObservation>
}

type Entry = {
  repoId: string
  hostId: string
  repoPath: string
  runtimeKey: string
  revision: number
  retired: boolean
  success: WorktreeCatalogObservation | null
  failure: WorktreeCatalogObservation | null
  flight: Flight | null
}

const entries = new Map<string, Entry>()

onWorktreeScanGenerationBump((repoPath) => invalidateWorktreeCatalogForRepoPath(repoPath))
// Route-changing writes and WSL discovery answers retire obsolete owners even when no reader follows.
onWorktreeRouteInputsChanged(() => retireObsoleteWorktreeCatalogs())
onWslDiscoveryChanged(() => retireObsoleteWorktreeCatalogs())
const entryByObservation = new WeakMap<WorktreeCatalogObservation, Entry>()

/** Owner identity: repo, host and the project runtime that runs Git (distro, selected Git, repair state). */
function entryKey(repoId: string, hostId: string, runtimeKey: string): string {
  return `${repoId}\0${hostId}\0${runtimeKey}`
}

function releaseWitness(observation: WorktreeCatalogObservation | null): void {
  const witness = observation?.witness
  if (witness) {
    observation.witness = undefined
    witness.release()
  }
}

function retireEntry(key: string, entry: Entry): void {
  entries.delete(key)
  entry.retired = true
  entry.revision += 1
  releaseWitness(entry.success)
}

function isLive(entry: Entry): boolean {
  return (
    !entry.retired &&
    isLiveWorktreeCatalogRoute(entry.repoId, entry.hostId, {
      repoPath: entry.repoPath,
      runtimeKey: entry.runtimeKey
    })
  )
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
      success: null,
      failure: null,
      flight: null
    }
    entries.set(key, entry)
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
  // Capture before Git can yield so a concurrent mutation is never stamped as observed.
  const revision = entry.revision
  const generation = getLocalWorktreeScanGeneration(entry.repoId)
  const startedAt = Date.now()
  const probe = pendingProbe ?? requirement.verifier?.probe() ?? null
  const witness = plan.captureWitness?.()
  const run = (adminFingerprint: string | null): Promise<WorktreeCatalogObservation> =>
    plan
      .scan()
      .catch((error: unknown): WorktreeCatalogOutcome => ({ kind: 'failed', error }))
      .then((outcome) => {
        const completedAt = Math.max(startedAt, Date.now())
        const observation: WorktreeCatalogObservation = {
          outcome:
            outcome.kind === 'rows'
              ? // Owners are per repo id, so this registration's locator cannot leak into another.
                {
                  kind: 'rows',
                  worktrees: preserveFolderUpgradeWorktreePath(repo, outcome.worktrees)
                }
              : outcome,
          startedAt,
          completedAt,
          generation,
          revision,
          adminFingerprint,
          startedBy: requirement.kind,
          witness,
          // A pre-scan fingerprint can only vouch from scan start; the first verifier read after it probes once.
          confirmedAt: adminFingerprint ? startedAt : completedAt
        }
        entryByObservation.set(observation, entry)
        if (entry.flight === flight) {
          entry.flight = null
        }
        publish(entry, observation, plan)
        return observation
      })
  const flight: Flight = {
    revision,
    // The fingerprint must settle before Git reads, or it could vouch for a mutation the scan missed.
    promise: probe
      ? probe.then((result) => run(result === 'timeout' ? null : result.fingerprint))
      : run(null)
  }
  entry.flight = flight
  return flight
}

function publish(
  entry: Entry,
  observation: WorktreeCatalogObservation,
  plan: WorktreeCatalogFlightPlan
): void {
  const live = isLive(entry)
  if (observation.outcome.kind === 'failed') {
    // Like the evidence gate's own claim, a failed pass is not retried on every read (#17775); new evidence re-arms it.
    observation.witness = undefined
    if (live && (entry.failure?.startedAt ?? -1) <= observation.startedAt) {
      entry.failure = observation
    }
    return
  }
  // An obsolete route or a newer published observation keeps late completions out.
  if (!live || (entry.success?.startedAt ?? -1) > observation.startedAt) {
    releaseWitness(observation)
    return
  }
  releaseWitness(entry.success)
  entry.success = observation
  if (entry.failure && entry.failure.startedAt <= observation.startedAt) {
    entry.failure = null
  }
  if (isCurrent(entry, observation)) {
    plan.observed?.(observation)
  }
}

function acceptable(
  observation: WorktreeCatalogObservation,
  requirement: WorktreeCatalogRequirement,
  now: number
): boolean {
  if (requirement.needsHygieneClaim?.() && !observation.witness?.hygieneDue) {
    return false
  }
  // Runtime verifier readers trust rows from their confirmation; desktop keeps its completion-timed
  // window, which a verifier answer can only extend.
  const basis = !requirement.verifier
    ? observation.completedAt
    : requirement.kind === 'runtime'
      ? observation.confirmedAt
      : Math.max(observation.completedAt, observation.confirmedAt)
  // A completion-timed reuse must not outlive the verifier's full-list ceiling, which runs from scan start.
  const withinCeiling =
    !requirement.verifier || now - observation.startedAt < requirement.verifier.ceilingMs
  return withinCeiling && now - basis <= requirement.maxAgeMs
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
  for (let flights = 0; flights < (requirement.overtakenFlights ?? 1); flights += 1) {
    const now = Date.now()
    const failure = entry.failure
    if (
      failure?.outcome.kind === 'failed' &&
      isCurrent(entry, failure) &&
      now - failure.startedAt <= requirement.maxAgeMs &&
      ((requirement.reusesFailure && failure.startedBy === requirement.kind) ||
        isUnavailableWorktreeCatalogRoot(failure.outcome.error))
    ) {
      return { observation: failure, superseded: false }
    }
    const success = entry.success
    let pendingProbe: Promise<WorktreeAdminProbeResult> | null = null
    if (success && isCurrent(entry, success)) {
      if (acceptable(success, requirement, now)) {
        return { observation: success, superseded: false }
      }
      if (requirement.verifier && !requirement.needsHygieneClaim?.()) {
        const verification = await verify(success, requirement.verifier, now)
        if (verification.reuse && entry.success === success && isCurrent(entry, success)) {
          success.confirmedAt = Math.max(success.confirmedAt, Date.now())
          return { observation: success, superseded: false }
        }
        pendingProbe = verification.reuse ? null : verification.probe
      }
    }
    // The route can be replaced across any await; obsolete readers never start Git.
    if (!isLive(entry)) {
      break
    }
    // At most one flight per owner: a reader arriving after an invalidation waits for the
    // overtaken flight, then starts the single trailing one.
    last = await (entry.flight ?? startFlight(entry, repo, requirement, plan, pendingProbe)).promise
    if (isCurrent(entry, last)) {
      return { observation: last, superseded: false }
    }
  }
  return { observation: last ?? entry.success, superseded: true }
}

/** Last known observation, current or not, for last-known fallbacks and projections. */
export function peekWorktreeCatalog(
  repo: Repo,
  runtimeKey: string
): { observation: WorktreeCatalogObservation; current: boolean } | null {
  const entry = entries.get(entryKey(repo.id, getRepoExecutionHostId(repo), runtimeKey))
  const observation = entry?.success
  if (!entry || !observation || !areWorktreePathsEqual(entry.repoPath, repo.path)) {
    return null
  }
  return { observation, current: isCurrent(entry, observation) }
}

/** Destructive consumers recheck this after their own awaits, with the owner's own authority rules. */
export function isCurrentWorktreeCatalogObservation(
  observation: WorktreeCatalogObservation
): boolean {
  const entry = entryByObservation.get(observation)
  // A newer published success supersedes this one even when nothing invalidated the owner.
  return entry !== undefined && entry.success === observation && isCurrent(entry, observation)
}

/** Stops readers from reusing settled rows; joiners of an older flight follow the next one. */
export function invalidateWorktreeCatalogForRepo(repoId: string): void {
  for (const entry of entries.values()) {
    if (entry.repoId === repoId) {
      entry.revision += 1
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
