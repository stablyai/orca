import type { GitWorktreeInfo, WorktreeHeadIdentity } from '../../../shared/worktree/types'
import { parseWorktreePreparationPathOwnerPid } from '../../../shared/worktree/creation/create-preparation'
import type { NativeLocalWorktreeMetadataScanExpectation } from '../../persistence/tracking-repos/missing-local-worktree-metadata-pruning'
import { canonicalWorktreePath } from '../../git/worktrees/catalog/worktree-path-comparison'

/** One `git worktree list`; a confirmed missing/non-repo stays distinct from a failed run. */
export type WorktreeCatalogOutcome =
  | { kind: 'rows'; worktrees: GitWorktreeInfo[] }
  | { kind: 'true-empty' }
  | { kind: 'failed'; error: unknown }

/** Captured before Git runs; destructive consumers claim it at most once. */
export type WorktreeCatalogWitness = {
  readonly authorizedRootsRevision: number
  /** Roots revision after this observation registered its roots; later side effects fence on it. */
  rootsRevision: number
  readonly hygieneDue: boolean
  readonly expectation?: NativeLocalWorktreeMetadataScanExpectation
  /** Marks the prune gate started when a non-claiming scan's witness is later claimed by a pruning reader. */
  readonly claimPruneStart?: () => void
  /** Returns an unconsumed claim so the evidence gate can re-arm. */
  readonly release: () => void
}

export type WorktreeCatalogObservation = {
  readonly outcome: WorktreeCatalogOutcome
  /** Scan start: verification never moves it, so the full-list ceiling cannot slide. */
  readonly startedAt: number
  /** Scan end: freshness windows run from here, so a scan slower than the window still yields usable rows. */
  readonly completedAt: number
  readonly generation: number
  readonly revision: number
  /** Settled before the scan started; without one the rows cannot be verified. */
  readonly adminFingerprint: string | null
  readonly startedBy: WorktreeCatalogReaderKind
  witness: WorktreeCatalogWitness | undefined
  /** Scan end (scan start when fingerprinted before the scan), or the latest verifier answer that let a reader reuse these rows. */
  confirmedAt: number
}

export type WorktreeCatalogFlightPlan = {
  scan: () => Promise<WorktreeCatalogOutcome>
  captureWitness?: () => WorktreeCatalogWitness | undefined
  observed?: (observation: WorktreeCatalogObservation) => void
}

/** A settled probe (null: admin state unreadable), or 'timeout' once its budget expired. */
export type WorktreeAdminProbeResult = { fingerprint: string | null } | 'timeout'

export type WorktreeCatalogVerifier = {
  /** Full-list ceiling measured from scan start. */
  ceilingMs: number
  /** One outstanding probe per repo, shared by concurrent callers and bounded by its own budget;
   * 'timeout' reuses rows without proving them (#19312). */
  probe: () => Promise<WorktreeAdminProbeResult>
  onUnknown?: (reason: string) => void
}

export type WorktreeCatalogReaderKind = 'desktop' | 'runtime'

export type WorktreeCatalogRequirement = {
  kind: WorktreeCatalogReaderKind
  /** Oldest confirmation this reader accepts; a fresher demand refreshes the shared observation. */
  maxAgeMs: number
  /** Reuse failures only from this reader kind's own attempts; another kind's failure never blacks out a retry. */
  reusesFailure?: boolean
  verifier?: WorktreeCatalogVerifier
  /** Trailing flights this read follows when mutations overtake it; callers with their own rescan loop keep 1. */
  overtakenFlights?: number
  /** Destructive hygiene is due: rows without a pre-scan hygiene claim are not good enough for this reader. */
  needsHygieneClaim?: () => boolean
}

export type WorktreeCatalogRead = {
  /** Null only for a request whose route was replaced before any observation existed. */
  observation: WorktreeCatalogObservation | null
  /** Invalidations kept overtaking scans; callers must not treat these rows as authoritative. */
  superseded: boolean
}

/**
 * Immutably patches `head`/`branch` on an existing rows observation from spawn-free head identity
 * reads. Returns `null` if any changed path is absent from the observation (structural mismatch),
 * signaling the caller to fall back to a full catalog invalidation. `fresh` heads (re-read but not
 * necessarily moved) patch only rows the observation already lists, e.g. not filtered preparations.
 * Returns the same observation when no row differs.
 */
export function patchWorktreeObservationHeads(
  observation: WorktreeCatalogObservation,
  changed: readonly WorktreeHeadIdentity[],
  fresh: readonly WorktreeHeadIdentity[] = []
): WorktreeCatalogObservation | null {
  if (observation.outcome.kind !== 'rows') {
    return null
  }
  const updates = new Map<string, { identity: WorktreeHeadIdentity; required: boolean }>()
  for (const identity of changed) {
    // Hidden `.orca-preparing/<pid>-<uuid>` checkouts are filtered out of visible catalog rows,
    // so HEAD moves inside them patch only if listed rather than failing as a structural mismatch.
    updates.set(canonicalWorktreePath(identity.worktreePath), {
      identity,
      required: parseWorktreePreparationPathOwnerPid(identity.worktreePath) === null
    })
  }
  for (const identity of fresh) {
    const key = canonicalWorktreePath(identity.worktreePath)
    // Fresh reads are at least as new as moves absorbed by an earlier pass.
    updates.set(key, { identity, required: updates.get(key)?.required ?? false })
  }
  let required = 0
  for (const update of updates.values()) {
    required += update.required ? 1 : 0
  }
  let matchedRequired = 0
  let modified = false
  const worktrees = observation.outcome.worktrees.map((worktree) => {
    const update = updates.get(canonicalWorktreePath(worktree.path))
    if (!update) {
      return worktree
    }
    matchedRequired += update.required ? 1 : 0
    const nextBranch = update.identity.branch ?? ''
    if (worktree.head === update.identity.head && worktree.branch === nextBranch) {
      return worktree
    }
    modified = true
    return { ...worktree, head: update.identity.head, branch: nextBranch }
  })
  if (matchedRequired < required) {
    return null
  }
  if (!modified) {
    return observation
  }
  return {
    ...observation,
    outcome: { kind: 'rows', worktrees },
    // Old pre-scan admin fingerprint no longer matches the moved HEAD; rely on adaptive TTL until next scan.
    adminFingerprint: null
  }
}

/** HEAD patches queued during a scan flight, merged by path so replay costs one row walk. */
export type PendingWorktreeHeadPatches = Map<
  string,
  { identity: WorktreeHeadIdentity; required: boolean }
>

export function queueWorktreeHeadPatch(
  pending: PendingWorktreeHeadPatches,
  changed: readonly WorktreeHeadIdentity[],
  fresh: readonly WorktreeHeadIdentity[]
): void {
  for (const identity of changed) {
    const key = canonicalWorktreePath(identity.worktreePath)
    const required =
      (pending.get(key)?.required ?? false) ||
      parseWorktreePreparationPathOwnerPid(identity.worktreePath) === null
    pending.set(key, { identity, required })
  }
  for (const identity of fresh) {
    const key = canonicalWorktreePath(identity.worktreePath)
    pending.set(key, { identity, required: pending.get(key)?.required ?? false })
  }
}

const headsPatchedListeners = new Set<(repoId: string) => void>()
const headPatchMismatchListeners = new Set<(repoId: string) => void>()

export function onWorktreeCatalogHeadsPatched(listener: (repoId: string) => void): () => void {
  headsPatchedListeners.add(listener)
  return () => headsPatchedListeners.delete(listener)
}

export function notifyWorktreeCatalogHeadsPatched(repoId: string): void {
  for (const listener of headsPatchedListeners) {
    listener(repoId)
  }
}

export function onWorktreeCatalogHeadPatchMismatch(listener: (repoId: string) => void): () => void {
  headPatchMismatchListeners.add(listener)
  return () => headPatchMismatchListeners.delete(listener)
}

export function notifyWorktreeCatalogHeadPatchMismatch(repoId: string): void {
  for (const listener of headPatchMismatchListeners) {
    listener(repoId)
  }
}

/**
 * Applies HEAD patches queued while a catalog scan was in flight. Returns the patched observation
 * when every queued patch matched the settled rows, or calls `onMismatch` so callers rescan.
 */
export function applyPendingFlightHeadPatches(
  observation: WorktreeCatalogObservation,
  pending: PendingWorktreeHeadPatches,
  isCurrentObservation: boolean,
  onMismatch: () => void
): { observation: WorktreeCatalogObservation; patched: boolean } {
  if (pending.size === 0 || !isCurrentObservation) {
    return { observation, patched: false }
  }
  const changed: WorktreeHeadIdentity[] = []
  const fresh: WorktreeHeadIdentity[] = []
  for (const { identity, required } of pending.values()) {
    if (required) {
      changed.push(identity)
    } else {
      fresh.push(identity)
    }
  }
  const next = patchWorktreeObservationHeads(observation, changed, fresh)
  if (!next) {
    onMismatch()
    return { observation, patched: false }
  }
  return { observation: next, patched: next !== observation }
}

export function releaseWorktreeObservationWitness(
  observation: WorktreeCatalogObservation | null
): void {
  const witness = observation?.witness
  if (witness) {
    observation.witness = undefined
    witness.release()
  }
}

export function isWorktreeObservationAcceptable(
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

export function publishWorktreeCatalogObservation(
  entry: {
    success: WorktreeCatalogObservation | null
    failure: WorktreeCatalogObservation | null
  },
  observation: WorktreeCatalogObservation,
  plan: WorktreeCatalogFlightPlan,
  live: boolean,
  isCurrentObservation: boolean
): void {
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
    releaseWorktreeObservationWitness(observation)
    return
  }
  releaseWorktreeObservationWitness(entry.success)
  entry.success = observation
  if (entry.failure && entry.failure.startedAt <= observation.startedAt) {
    entry.failure = null
  }
  if (isCurrentObservation) {
    plan.observed?.(observation)
  }
}

export function patchMatchingCatalogEntries<
  TEntry extends {
    repoId: string
    flight: { pendingHeadPatches: PendingWorktreeHeadPatches } | null
    success: WorktreeCatalogObservation | null
  }
>(
  entries: Iterable<TEntry>,
  repoId: string,
  {
    changed,
    fresh
  }: { changed: readonly WorktreeHeadIdentity[]; fresh: readonly WorktreeHeadIdentity[] },
  isLiveEntry: (entry: TEntry) => boolean,
  isCurrentEntry: (entry: TEntry, observation: WorktreeCatalogObservation) => boolean,
  isCurrentFlight: (entry: TEntry) => boolean,
  onCommit: (entry: TEntry, patched: WorktreeCatalogObservation) => void
): boolean {
  if (changed.length === 0 && fresh.length === 0) {
    return true
  }
  const pending: [TEntry, WorktreeCatalogObservation][] = []
  const pendingFlights: { pendingHeadPatches: PendingWorktreeHeadPatches }[] = []
  for (const entry of entries) {
    if (entry.repoId !== repoId || !isLiveEntry(entry)) {
      continue
    }
    if (entry.flight !== null) {
      if (!isCurrentFlight(entry)) {
        return false
      }
      pendingFlights.push(entry.flight)
      if (!entry.success || !isCurrentEntry(entry, entry.success)) {
        continue
      }
    }
    if (!entry.success || !isCurrentEntry(entry, entry.success)) {
      return false
    }
    const patched = patchWorktreeObservationHeads(entry.success, changed, fresh)
    if (!patched) {
      return false
    }
    if (patched !== entry.success) {
      pending.push([entry, patched])
    }
  }
  for (const flight of pendingFlights) {
    queueWorktreeHeadPatch(flight.pendingHeadPatches, changed, fresh)
  }
  for (const [entry, patched] of pending) {
    if (entry.success) {
      entry.success.witness = undefined
    }
    entry.success = patched
    onCommit(entry, patched)
  }
  if (pending.length > 0) {
    notifyWorktreeCatalogHeadsPatched(repoId)
  }
  return true
}
