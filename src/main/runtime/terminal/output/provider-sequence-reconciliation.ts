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

// Cap only while endpoint loss is pending: detached bytes never cross main's stream, whereas warm attaches can legitimately lead for in-flight frames.
export function translateProviderSnapshotSequence(params: {
  providerOffset: number
  providerSeq: number
  currentSequence: number
  lossSequence: number | undefined
  maxBeforeReanchor?: number
}): number {
  const translated = params.providerOffset + Math.floor(params.providerSeq)
  if (params.lossSequence === undefined) {
    return translated
  }
  const anchor = resolveEndpointLossAnchorSequence(
    params.currentSequence,
    params.lossSequence,
    params.maxBeforeReanchor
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
