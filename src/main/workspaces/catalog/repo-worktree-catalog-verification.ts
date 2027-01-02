import type {
  WorktreeAdminProbeResult,
  WorktreeCatalogFlightPlan,
  WorktreeCatalogObservation,
  WorktreeCatalogOutcome,
  WorktreeCatalogRequirement,
  WorktreeCatalogVerifier
} from './repo-worktree-catalog-observation'
import { canonicalWorktreePath } from '../../git/worktrees/catalog/worktree-path-comparison'
import { hasInFlightWorktreeScanForRepo } from '../../git/worktrees/catalog/worktree-scan-cache'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import {
  computeUnavailableRootBackoffMs,
  isUnavailableWorktreeCatalogRoot,
  UNAVAILABLE_ROOT_BACKOFF_BASE_MS
} from './worktree-catalog-scan-availability'

export const MIN_TRAILING_FLIGHT_COOLDOWN_MS = 1_000
export const MAX_TRAILING_FLIGHT_COOLDOWN_MS = 5_000

export function trailingFlightCooldownMs(startedAt: number, completedAt: number): number {
  return Math.min(
    MAX_TRAILING_FLIGHT_COOLDOWN_MS,
    Math.max(MIN_TRAILING_FLIGHT_COOLDOWN_MS, completedAt - startedAt)
  )
}

export function runCatalogScanFlight(args: {
  repoPath: string
  requirement: WorktreeCatalogRequirement
  plan: WorktreeCatalogFlightPlan
  probe: Promise<WorktreeAdminProbeResult> | null
  witness: WorktreeCatalogObservation['witness']
  startedAt: number
  watchCoverageToken: number | null
  generation: number
  revision: number
  normalizeRows: (worktrees: GitWorktreeInfo[]) => GitWorktreeInfo[]
  resolveSelectedCheckoutCanonicalPath?: (
    worktrees: GitWorktreeInfo[]
  ) => Promise<string | undefined>
  onCompleted: (observation: WorktreeCatalogObservation) => void
}): Promise<WorktreeCatalogObservation> {
  const {
    requirement,
    plan,
    probe,
    witness,
    startedAt,
    generation,
    revision,
    normalizeRows,
    resolveSelectedCheckoutCanonicalPath,
    onCompleted
  } = args
  const run = (fingerprint: string | null): Promise<WorktreeCatalogObservation> => {
    // A shared listing may predate the probe or watch attach; it cannot be certified by either.
    const joinedOlderScan =
      !requirement.verifyNow &&
      hasInFlightWorktreeScanForRepo(canonicalWorktreePath(args.repoPath))
    const adminFingerprint = fingerprint && !joinedOlderScan ? fingerprint : null
    const watchCoverageToken = joinedOlderScan ? null : args.watchCoverageToken
    return plan
      .scan()
      .catch((error: unknown): WorktreeCatalogOutcome => ({ kind: 'failed', error }))
      .then(async (outcome) => {
        const normalizedOutcome: WorktreeCatalogOutcome =
          outcome.kind === 'rows'
            ? // Owners are per repo id, so this registration's locator cannot leak into another.
              {
                kind: 'rows',
                worktrees: normalizeRows(outcome.worktrees)
              }
            : outcome
        const selectedCheckoutCanonicalPath =
          normalizedOutcome.kind === 'rows' && resolveSelectedCheckoutCanonicalPath
            ? await resolveSelectedCheckoutCanonicalPath(normalizedOutcome.worktrees)
            : undefined
        const completedAt = Math.max(startedAt, Date.now())
        const observation: WorktreeCatalogObservation = {
          outcome: normalizedOutcome,
          ...(selectedCheckoutCanonicalPath ? { selectedCheckoutCanonicalPath } : {}),
          startedAt,
          completedAt,
          generation,
          revision,
          adminFingerprint,
          watchCoverageToken,
          startedBy: requirement.kind,
          witness,
          // A pre-scan fingerprint can only vouch from scan start; the first verifier read after it probes once.
          confirmedAt: adminFingerprint ? startedAt : completedAt
        }
        onCompleted(observation)
        return observation
      })
  }
  // The fingerprint must settle before Git reads, or it could vouch for a mutation the scan missed.
  return probe
    ? probe.then((result) => run(result === 'timeout' ? null : result.fingerprint))
    : run(null)
}

export function createDelayedFlight(
  delayMs: number,
  onFire: () => Promise<WorktreeCatalogObservation | null>,
  onCancel: () => void
): { promise: Promise<WorktreeCatalogObservation | null>; cancelDelay: () => void } {
  let cancelDelay!: () => void
  const promise = new Promise<WorktreeCatalogObservation | null>((resolve) => {
    const timer = setTimeout(() => {
      resolve(Promise.resolve().then(onFire))
    }, delayMs)
    timer.unref?.()
    cancelDelay = () => {
      clearTimeout(timer)
      onCancel()
      resolve(null)
    }
  })
  return { promise, cancelDelay }
}

export function stampUnavailableRootFailure(
  previous: WorktreeCatalogObservation | null,
  observation: WorktreeCatalogObservation
): void {
  if (
    observation.outcome.kind !== 'failed' ||
    !isUnavailableWorktreeCatalogRoot(observation.outcome.error)
  ) {
    return
  }
  const previousCount =
    previous?.outcome.kind === 'failed' && isUnavailableWorktreeCatalogRoot(previous.outcome.error)
      ? (previous.unavailableRootFailureCount ?? 1)
      : 0
  const count = previousCount + 1
  observation.unavailableRootFailureCount = count
  observation.unavailableRootBackoffMs = computeUnavailableRootBackoffMs(count)
}

export function releaseCatalogWitness(observation: WorktreeCatalogObservation | null): void {
  const witness = observation?.witness
  if (witness) {
    observation.witness = undefined
    witness.release()
  }
}

export type WorktreeCatalogPublication = {
  success: WorktreeCatalogObservation | null
  failure: WorktreeCatalogObservation | null
  revision: number
  announcedRevision?: number
  observerId?: symbol
}

export function publishCatalogObservation(
  entry: WorktreeCatalogPublication,
  observation: WorktreeCatalogObservation,
  plan: WorktreeCatalogFlightPlan,
  live: boolean,
  isCurrent: boolean
): void {
  if (observation.outcome.kind === 'failed') {
    // Like the evidence gate's own claim, a failed pass is not retried on every read (#17775); new evidence re-arms it.
    observation.witness = undefined
    if (live && (entry.failure?.startedAt ?? -1) <= observation.startedAt) {
      stampUnavailableRootFailure(entry.failure, observation)
      entry.failure = observation
      if (isCurrent) {
        entry.announcedRevision = undefined
      }
    }
    return
  }
  // An obsolete route or a newer published observation keeps late completions out.
  if (!live || (entry.success?.startedAt ?? -1) > observation.startedAt) {
    releaseCatalogWitness(observation)
    return
  }
  const previous = entry.success
  releaseCatalogWitness(previous)
  entry.success = observation
  if (entry.failure && entry.failure.startedAt <= observation.startedAt) {
    entry.failure = null
  }
  if (isCurrent) {
    // A newly registered runtime must be able to warm its first resolved snapshot.
    const announce =
      previous?.outcome.kind === 'rows' &&
      entry.observerId === plan.observerId &&
      entry.announcedRevision !== entry.revision
    entry.observerId = plan.observerId
    entry.announcedRevision = undefined
    plan.observed?.(observation, announce)
  }
}

export function isReusableFailure(
  failure: WorktreeCatalogObservation,
  requirement: WorktreeCatalogRequirement,
  now: number
): boolean {
  if (failure.outcome.kind !== 'failed') {
    return false
  }
  const unavailableRoot = isUnavailableWorktreeCatalogRoot(failure.outcome.error)
  const baseWindowMs = requirement.failureMaxAgeMs ?? requirement.maxAgeMs
  const windowMs = unavailableRoot
    ? Math.max(baseWindowMs, failure.unavailableRootBackoffMs ?? UNAVAILABLE_ROOT_BACKOFF_BASE_MS)
    : baseWindowMs
  // Time failure reuse from completion so 30 s timeouts don't expire immediately on finish.
  return (
    now - failure.completedAt <= windowMs &&
    ((Boolean(requirement.reusesFailure) && failure.startedBy === requirement.kind) ||
      unavailableRoot)
  )
}

type Verification =
  | { renew: 'confirmedAt' | 'timeoutReuseAt' }
  | { renew: false; probe: Promise<WorktreeAdminProbeResult> | null }

/** Whether a reader may take these rows as-is, without probing or scanning. */
export function acceptable(
  observation: WorktreeCatalogObservation,
  requirement: WorktreeCatalogRequirement,
  now: number
): boolean {
  if (requirement.needsHygieneClaim?.() && !observation.witness?.hygieneDue) {
    return false
  }
  // Runtime verifier readers trust rows from their confirmation; desktop keeps its completion-timed
  // window, which a verifier answer can only extend.
  const reusableAt = Math.max(observation.confirmedAt, observation.timeoutReuseAt ?? 0)
  const basis = !requirement.verifier
    ? observation.completedAt
    : requirement.kind === 'runtime'
      ? reusableAt
      : Math.max(observation.completedAt, reusableAt)
  // A completion-timed reuse must not outlive the verifier's full-list ceiling, which runs from scan start.
  const withinCeiling =
    !requirement.verifier || now - observation.startedAt < requirement.verifier.ceilingMs
  return withinCeiling && now - basis <= requirement.maxAgeMs
}

/** Reuse when a probe proves, or cannot yet disprove (#19312), that rows fingerprinted before their scan still hold. */
export async function verify(
  observation: WorktreeCatalogObservation,
  verifier: WorktreeCatalogVerifier,
  now: number,
  fresh = false
): Promise<Verification> {
  // Without a fingerprint from before its scan, no probe can certify these rows.
  if (
    observation.outcome.kind !== 'rows' ||
    !observation.adminFingerprint ||
    now - observation.startedAt >= verifier.ceilingMs
  ) {
    return { renew: false, probe: null }
  }
  const probe = verifier.probe({ fresh })
  const current = await probe
  if (current === 'timeout') {
    // Unknown is not proof, but rescanning slow mounts on every read amplifies load (#19312).
    if (fresh) {
      return { renew: false, probe }
    }
    verifier.onUnknown?.('probe expired')
    return { renew: 'timeoutReuseAt' }
  }
  // A mismatching probe settled before the rescan, so it becomes that scan's fingerprint.
  return current.fingerprint !== null && observation.adminFingerprint === current.fingerprint
    ? { renew: 'confirmedAt' }
    : { renew: false, probe }
}

/**
 * Arm settled rows with a new hygiene witness instead of rescanning. The witness is captured before a
 * fresh probe, exactly as a flight captures it before Git, and only a probe that proves the pre-scan
 * fingerprint still holds lets the rows stand in for a scan started after the witness. Timeouts and
 * unreadable admin state prove nothing for a destructive pass, so they fall back to the flight.
 */
export async function recertify(
  observation: WorktreeCatalogObservation,
  verifier: WorktreeCatalogVerifier,
  plan: WorktreeCatalogFlightPlan,
  now: number,
  isStillCurrent: () => boolean
): Promise<Verification> {
  if (
    !plan.captureWitness ||
    observation.outcome.kind !== 'rows' ||
    !observation.adminFingerprint ||
    now - observation.startedAt >= verifier.ceilingMs
  ) {
    return { renew: false, probe: null }
  }
  const witness = plan.captureWitness()
  if (!witness) {
    return { renew: false, probe: null }
  }
  const probe = verifier.probe({ fresh: true })
  const result = await probe
  if (
    result === 'timeout' ||
    result.fingerprint === null ||
    result.fingerprint !== observation.adminFingerprint ||
    !isStillCurrent()
  ) {
    // Re-arms a claim this capture started, so the trailing flight's own witness owns the pass.
    witness.release()
    // A settled mismatch precedes the rescan, so it becomes that scan's fingerprint.
    return { renew: false, probe }
  }
  const replaced = observation.witness
  observation.witness = witness
  replaced?.release()
  // A flight's post-publish bookkeeping: roots registration stamps this witness's revision.
  plan.observed?.(observation)
  return { renew: 'confirmedAt' }
}
