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

/** Main's sequence at an endpoint loss and the daemon connection that dropped. */
export type EndpointLoss = { sequence: number; connection: number }

// Older losses only matter to an attach answered on a connection that old.
const MAX_PENDING_ENDPOINT_LOSSES = 8

export function recordEndpointLoss(
  pending: readonly EndpointLoss[] | undefined,
  loss: EndpointLoss
): EndpointLoss[] {
  const previous = pending ?? []
  const last = previous.at(-1)
  const kept =
    last && last.connection === loss.connection ? previous.slice(0, -1) : previous.slice()
  kept.push(loss)
  return kept.slice(-MAX_PENDING_ENDPOINT_LOSSES)
}

/** Splits pending losses at the connection that answered an attach: older drops precede its snapshot, its own drop ended the stream it made. */
export function splitEndpointLossesAtAttach(
  pending: readonly EndpointLoss[] | undefined,
  answeringConnection: number | undefined
): { lastBeforeSnapshot: EndpointLoss | undefined; afterSnapshot: EndpointLoss[] } {
  if (answeringConnection === undefined) {
    return { lastBeforeSnapshot: pending?.at(-1), afterSnapshot: [] }
  }
  const before: EndpointLoss[] = []
  const after: EndpointLoss[] = []
  for (const loss of pending ?? []) {
    ;(loss.connection < answeringConnection ? before : after).push(loss)
  }
  return { lastBeforeSnapshot: before.at(-1), afterSnapshot: after }
}

/** Takes the losses an attach reconciles, leaving the drops that ended its own stream pending. */
export function takeEndpointLossesForAttach(
  pendingByPtyId: Map<string, EndpointLoss[]>,
  ptyId: string,
  answeringConnection: number | undefined
): EndpointLoss | undefined {
  const losses = splitEndpointLossesAtAttach(pendingByPtyId.get(ptyId), answeringConnection)
  if (losses.afterSnapshot.length > 0) {
    // The re-attach those drops force still has to re-anchor past their detached output.
    pendingByPtyId.set(ptyId, losses.afterSnapshot)
  } else {
    pendingByPtyId.delete(ptyId)
  }
  return losses.lastBeforeSnapshot
}

/** Moves pending losses into main's renumbered stream after a first continued attach rebases it. */
export function rebaseEndpointLosses(
  pendingByPtyId: Map<string, EndpointLoss[]>,
  ptyId: string,
  delta: number
): void {
  const pending = pendingByPtyId.get(ptyId)
  if (pending && delta !== 0) {
    pendingByPtyId.set(
      ptyId,
      pending.map((loss) => ({ ...loss, sequence: Math.max(0, loss.sequence + delta) }))
    )
  }
}

// Cap only while endpoint loss is pending: detached bytes never cross main's stream, whereas warm attaches can legitimately lead for in-flight frames.
export type AttachProviderSequence = {
  value: number
  generation: 'continued' | 'reset'
  connection?: number
  snapshotValue?: number
}

/** Bytes a reattach's painted snapshot covers past the stream's attach point; they also arrive live. */
export function providerSnapshotLead(
  providerSequence: Pick<AttachProviderSequence, 'value' | 'snapshotValue'>
): number {
  const { value, snapshotValue } = providerSequence
  return typeof snapshotValue === 'number' &&
    Number.isFinite(snapshotValue) &&
    snapshotValue > value
    ? Math.floor(snapshotValue) - Math.floor(value)
    : 0
}

export function translateProviderSnapshotSequence(params: {
  providerOffset: number
  providerSeq: number
  currentSequence: number
  losses: readonly EndpointLoss[] | undefined
  answeringConnection?: number
  runtimeSequenceAtSpawnStart?: number
}): number {
  const translated = params.providerOffset + Math.floor(params.providerSeq)
  const loss = splitEndpointLossesAtAttach(
    params.losses,
    params.answeringConnection
  ).lastBeforeSnapshot
  if (!loss) {
    return translated
  }
  const anchor = resolveEndpointLossAnchorSequence(
    params.currentSequence,
    loss.sequence,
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
