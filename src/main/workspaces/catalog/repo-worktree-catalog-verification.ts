import type {
  WorktreeAdminProbeResult,
  WorktreeCatalogFlightPlan,
  WorktreeCatalogObservation,
  WorktreeCatalogRead,
  WorktreeCatalogRequirement,
  WorktreeCatalogVerifier
} from './repo-worktree-catalog-observation'

type Verification =
  | { reuse: true; unverified?: true }
  | { reuse: false; probe: Promise<WorktreeAdminProbeResult> | null }

const unverifiedCatalogReuse = new WeakSet<WorktreeCatalogObservation>()

export function reuseCatalogObservation(
  observation: WorktreeCatalogObservation
): WorktreeCatalogRead {
  return {
    observation,
    superseded: false,
    ...(unverifiedCatalogReuse.has(observation) ? { unverifiedReuse: true } : {})
  }
}

export function recordCatalogVerification(
  observation: WorktreeCatalogObservation,
  unverified?: true
): WorktreeCatalogRead {
  if (unverified) {
    unverifiedCatalogReuse.add(observation)
  } else {
    unverifiedCatalogReuse.delete(observation)
  }
  return reuseCatalogObservation(observation)
}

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

/** Reuse when a probe proves, or cannot yet disprove (#19312), that rows fingerprinted before their scan still hold. */
export async function verify(
  observation: WorktreeCatalogObservation,
  verifier: WorktreeCatalogVerifier,
  now: number
): Promise<Verification> {
  // Without a fingerprint from before its scan, no probe can certify these rows.
  if (
    observation.outcome.kind !== 'rows' ||
    !observation.adminFingerprint ||
    now - observation.startedAt >= verifier.ceilingMs
  ) {
    return { reuse: false, probe: null }
  }
  const probe = verifier.probe()
  const current = await probe
  if (current === 'timeout') {
    // Unknown is not proof, but rescanning slow mounts on every read amplifies load (#19312).
    verifier.onUnknown?.('probe expired')
    return { reuse: true, unverified: true }
  }
  // A mismatching probe settled before the rescan, so it becomes that scan's fingerprint.
  return current.fingerprint !== null && observation.adminFingerprint === current.fingerprint
    ? { reuse: true }
    : { reuse: false, probe }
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
    return { reuse: false, probe: null }
  }
  const witness = plan.captureWitness()
  if (!witness) {
    return { reuse: false, probe: null }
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
    return { reuse: false, probe }
  }
  const replaced = observation.witness
  observation.witness = witness
  replaced?.release()
  // A flight's post-publish bookkeeping: roots registration stamps this witness's revision.
  plan.observed?.(observation)
  return { reuse: true }
}
