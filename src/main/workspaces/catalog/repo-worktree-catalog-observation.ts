import type { GitWorktreeInfo, WorktreeHeadIdentity } from '../../../shared/worktree/types'
import { parseWorktreePreparationPathOwnerPid } from '../../../shared/worktree/creation/create-preparation'
import type { NativeLocalWorktreeMetadataScanExpectation } from '../../persistence/tracking-repos/missing-local-worktree-metadata-pruning'
import { canonicalWorktreePath } from '../../git/worktrees/catalog/worktree-path-comparison'

/** One `git worktree list`; a successful empty catalog stays distinct from a failed run. */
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
  /** Scan end (start if fingerprinted), or a matching verifier probe. */
  confirmedAt: number
  /** A timeout can delay the next listing probe without renewing evidence for other consumers. */
  timeoutReuseAt?: number
  /** Git was seen past these rows: readers need a scan started since then. Unlike an invalidation,
   * the rows stay the fallback when that scan fails. */
  outdatedAt?: number
  /** Consecutive unavailable-root failures on this entry; drives desktop and runtime backoff reuse. */
  unavailableRootFailureCount?: number
  unavailableRootBackoffMs?: number
}

export type WorktreeCatalogFlightPlan = {
  scan: () => Promise<WorktreeCatalogOutcome>
  captureWitness?: () => WorktreeCatalogWitness | undefined
  observerId?: symbol
  observed?: (observation: WorktreeCatalogObservation, announceListingChange?: boolean) => void
}

/** A settled probe (null: admin state unreadable), or 'timeout' once its budget expired. */
export type WorktreeAdminProbeResult = { fingerprint: string | null } | 'timeout'

export type WorktreeCatalogVerifier = {
  /** Full-list ceiling measured from scan start. */
  ceilingMs: number
  /** One outstanding probe per repo, shared by concurrent callers and bounded by its own budget;
   * 'timeout' reuses rows without proving them (#19312). `fresh` never joins a probe that began
   * before the call, so its answer describes admin state after anything the caller captured first. */
  probe: (options?: { fresh?: boolean }) => Promise<WorktreeAdminProbeResult>
  onUnknown?: (reason: string) => void
}

export type WorktreeCatalogReaderKind = 'desktop' | 'runtime'

export type WorktreeCatalogRequirement = {
  kind: WorktreeCatalogReaderKind
  /** Oldest confirmation this reader accepts; a fresher demand refreshes the shared observation. */
  maxAgeMs: number
  /** Require a new probe or listing for this read, even when a scan is already in flight. */
  verifyNow?: boolean
  /** Reuse failures only from this reader kind's own attempts; another kind's failure never blacks out a retry. */
  reusesFailure?: boolean
  /** How long after it ends a failure is reused before a retry; defaults to `maxAgeMs`. */
  failureMaxAgeMs?: number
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

const headsPatchedListeners = new Set<(repoId: string) => void>()

export function onWorktreeCatalogHeadsPatched(listener: (repoId: string) => void): () => void {
  headsPatchedListeners.add(listener)
  return () => headsPatchedListeners.delete(listener)
}

export function patchMatchingCatalogEntries<
  TEntry extends {
    repoId: string
    flight: unknown
    success: WorktreeCatalogObservation | null
    failure: WorktreeCatalogObservation | null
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
  onCommit: (entry: TEntry, patched: WorktreeCatalogObservation) => void
): boolean {
  if (changed.length === 0 && fresh.length === 0) {
    return true
  }
  const pending: [TEntry, WorktreeCatalogObservation][] = []
  for (const entry of entries) {
    if (entry.repoId !== repoId || !isLiveEntry(entry)) {
      continue
    }
    if (entry.flight !== null || !entry.success || !isCurrentEntry(entry, entry.success)) {
      return false
    }
    // A current failure answers readers before the success; only a full invalidation recovers it.
    if (entry.failure && isCurrentEntry(entry, entry.failure)) {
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
  for (const [entry, patched] of pending) {
    if (entry.success) {
      entry.success.witness = undefined
    }
    entry.success = patched
    onCommit(entry, patched)
  }
  if (pending.length > 0) {
    for (const listener of headsPatchedListeners) {
      listener(repoId)
    }
  }
  return true
}

export type WorktreeCatalogFlight = {
  promise: Promise<WorktreeCatalogObservation | null>
  cancelDelay?: () => void
}

export type WorktreeCatalogOwnerEntry = {
  success: WorktreeCatalogObservation | null
  failure: WorktreeCatalogObservation | null
  revision: number
  announcedRevision?: number
  observerId?: symbol
  repoId: string
  hostId: string
  repoPath: string
  runtimeKey: string
  retired: boolean
  nextFlightAt: number
  flight: WorktreeCatalogFlight | null
}

export function createWorktreeCatalogOwnerEntry(
  repoId: string,
  hostId: string,
  repoPath: string,
  runtimeKey: string
): WorktreeCatalogOwnerEntry {
  return {
    repoId,
    hostId,
    repoPath,
    runtimeKey,
    revision: 0,
    retired: false,
    nextFlightAt: 0,
    success: null,
    failure: null,
    flight: null
  }
}
