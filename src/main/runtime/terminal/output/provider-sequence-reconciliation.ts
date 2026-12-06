export function resolveEndpointLossAnchorSequence(
  currentSequence: number,
  lossSequence: number,
  runtimeSequenceAtSpawnStart?: number
): number {
  const hasSpawnStart =
    typeof runtimeSequenceAtSpawnStart === 'number' &&
    Number.isFinite(runtimeSequenceAtSpawnStart) &&
    runtimeSequenceAtSpawnStart >= 0
  // Include bytes main received between spawn start and a mid-attach endpoint loss.
  return hasSpawnStart
    ? Math.min(currentSequence, Math.max(Math.floor(runtimeSequenceAtSpawnStart), lossSequence))
    : currentSequence
}

/** Endpoint losses since the last re-anchor; epochs order them against an attach's start. */
export type PendingEndpointLoss = {
  firstSequence: number
  firstEpoch: number
  latestSequence: number
  latestEpoch: number
}

export function recordEndpointLoss(
  pending: PendingEndpointLoss | undefined,
  sequence: number,
  epoch: number
): PendingEndpointLoss {
  return pending
    ? { ...pending, latestSequence: sequence, latestEpoch: epoch }
    : { firstSequence: sequence, firstEpoch: epoch, latestSequence: sequence, latestEpoch: epoch }
}

/** The loss an attach must leave pending because it dropped the stream that attach just made. */
export function endpointLossAfterAttachCapture(
  pending: PendingEndpointLoss | undefined,
  epochAtAttachStart: number | undefined
): PendingEndpointLoss | undefined {
  // Why: the daemon re-reports a loss only after the attach reply clears recovery, so a loss
  // later than both the attach start and an earlier pending loss came after the snapshot.
  if (
    !pending ||
    epochAtAttachStart === undefined ||
    pending.latestEpoch <= epochAtAttachStart ||
    pending.latestEpoch === pending.firstEpoch
  ) {
    return undefined
  }
  return recordEndpointLoss(undefined, pending.latestSequence, pending.latestEpoch)
}

/** Takes the pending losses an attach reconciles, leaving one that dropped the stream it made. */
export function takeEndpointLossesForAttach(
  pendingByPtyId: Map<string, PendingEndpointLoss>,
  ptyId: string,
  epochAtAttachStart: number | undefined
): PendingEndpointLoss | undefined {
  const pending = pendingByPtyId.get(ptyId)
  const lossAfterCapture = endpointLossAfterAttachCapture(pending, epochAtAttachStart)
  if (lossAfterCapture) {
    // The re-attach that loss triggers still has to re-anchor past its detached output.
    pendingByPtyId.set(ptyId, lossAfterCapture)
  } else {
    pendingByPtyId.delete(ptyId)
  }
  return pending
}

// Cap only while endpoint loss is pending: detached bytes never cross main's stream, whereas warm attaches can legitimately lead for in-flight frames.
export function translateProviderSnapshotSequence(params: {
  providerOffset: number
  providerSeq: number
  currentSequence: number
  lossSequence: number | undefined
  runtimeSequenceAtSpawnStart?: number
}): number {
  const translated = params.providerOffset + Math.floor(params.providerSeq)
  if (params.lossSequence === undefined) {
    return translated
  }
  const anchor = resolveEndpointLossAnchorSequence(
    params.currentSequence,
    params.lossSequence,
    params.runtimeSequenceAtSpawnStart
  )
  return Math.min(translated, anchor)
}

export function reconcileContinuedProviderOffset(params: {
  previousProviderOffset: number
  baseline: number
  currentSequence: number
  wasInitialized: boolean
  lossSequence: number | undefined
  runtimeSequenceAtSpawnStart?: number
}): { providerOffset: number; providerBaseline: number; missingDetachedOutput: boolean } {
  const staleBaseline = params.previousProviderOffset + params.baseline
  if (!params.wasInitialized || params.lossSequence === undefined) {
    return {
      providerOffset: params.previousProviderOffset,
      providerBaseline: staleBaseline,
      missingDetachedOutput: params.wasInitialized && staleBaseline > params.currentSequence
    }
  }
  const anchor = resolveEndpointLossAnchorSequence(
    params.currentSequence,
    params.lossSequence,
    params.runtimeSequenceAtSpawnStart
  )
  const missingDetachedOutput = staleBaseline > anchor
  // Detached daemon output never crosses main's stream; re-anchor the offset when the daemon ran ahead across the loss.
  const providerOffset = missingDetachedOutput
    ? anchor - params.baseline
    : params.previousProviderOffset
  return {
    providerOffset,
    providerBaseline: providerOffset + params.baseline,
    missingDetachedOutput
  }
}
