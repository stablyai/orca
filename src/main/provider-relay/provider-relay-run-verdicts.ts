import { cancelProviderRelayExitProbes } from './provider-relay-exit-probes'
import { noteKeptProviderRelayUnderNewerOrca } from './provider-relay-kept-rebind'

// Each chat's undecided-run verdict and the asks that may change it: an ask's verdict counts only
// if no close, deletion, new run or newer answer fenced it off since it began.

/** Chats whose current run's daemon start couldn't say at their newest applied ask. */
const unknownRuns = new Set<string>()
let askSeq = 0
export type ProviderRelayRunGoneProof = {
  instance: string
  relayId: string
  fresh: boolean
  treeCloseProven: boolean
  retention: 'none' | 'observation' | 'all'
}

export type ProviderRelayRunUnknownRequirement = {
  instance: string
  relayId: string
  requireTreeCloseProof: boolean
  requireFresh: boolean
}

function proofSatisfiesRequirement(
  proof: ProviderRelayRunGoneProof,
  req: ProviderRelayRunUnknownRequirement
): boolean {
  return (
    proof.instance === req.instance &&
    proof.relayId === req.relayId &&
    (!req.requireTreeCloseProof || proof.treeCloseProven) &&
    (!req.requireFresh || proof.fresh)
  )
}

const RETENTION_RANK: Record<ProviderRelayRunGoneProof['retention'], number> = {
  none: 0,
  observation: 1,
  all: 2
}

function recordGoneProof(
  existing: ProviderRelayRunGoneProof[] | undefined,
  next: ProviderRelayRunGoneProof,
  replaceOnDifferentRelay: boolean
): ProviderRelayRunGoneProof[] | undefined {
  if (!existing || existing.length === 0) {
    return [next]
  }
  const sameRelay = existing[0].instance === next.instance && existing[0].relayId === next.relayId
  if (!sameRelay) {
    return replaceOnDifferentRelay ? [next] : existing
  }
  // Keep distinct (fresh, treeCloseProven) tiers separate so two weak proofs never synthesize a strong one.
  const index = existing.findIndex(
    (proof) => proof.fresh === next.fresh && proof.treeCloseProven === next.treeCloseProven
  )
  if (index === -1) {
    return [...existing, next]
  }
  if (RETENTION_RANK[next.retention] <= RETENTION_RANK[existing[index].retention]) {
    return existing
  }
  const updated = [...existing]
  updated[index] = next
  return updated
}

/**
 * Per chat with an ask in flight: how many, and the newest ask a later answer, close, deletion or
 * new run fenced off. An ask's verdict applies only when it started after that floor.
 */
const asks = new Map<
  string,
  {
    inFlight: number
    floor: number
    unknownFloor: number
    fence: number
    runFence: number
    keptFloor: number
    decided: boolean
    goneProofs?: ProviderRelayRunGoneProof[]
    unknownReq?: ProviderRelayRunUnknownRequirement
  }
>()

/** Starts one ask; its number is passed back with its verdict. */
export function beginProviderRelayRunAsk(chatKey: string): number {
  const ask = asks.get(chatKey) ?? {
    inFlight: 0,
    floor: 0,
    unknownFloor: 0,
    fence: 0,
    runFence: 0,
    keptFloor: 0,
    decided: false
  }
  ask.inFlight += 1
  asks.set(chatKey, ask)
  askSeq += 1
  return askSeq
}

/** Ends one ask; a thrown ask (null) or one older than the floor leaves the verdict as it was. */
export function noteProviderRelayRunVerdict(
  chatKey: string,
  seq: number,
  verdict: 'kept' | 'gone' | 'unknown' | null,
  goneProof?: ProviderRelayRunGoneProof,
  unknownReq?: ProviderRelayRunUnknownRequirement
): boolean {
  const ask = asks.get(chatKey)
  if (!ask) {
    return false
  }
  let resolvedLateGone = false
  if (verdict === 'unknown' && seq > ask.floor && seq > ask.unknownFloor) {
    ask.floor = seq
    ask.decided = false
    ask.unknownReq = unknownReq
    unknownRuns.add(chatKey)
  } else if (((verdict === 'kept' && seq > ask.fence) || verdict === 'gone') && seq > ask.floor) {
    ask.floor = seq
    if (verdict === 'gone') {
      // The run is over: an older ask still reading its relay must not place it.
      ask.fence = askSeq
      if (goneProof) {
        ask.goneProofs = recordGoneProof(ask.goneProofs, goneProof, true)
      }
    } else {
      ask.keptFloor = seq
      ask.goneProofs = undefined
      cancelProviderRelayExitProbes(chatKey, true)
    }
    // No ask already in flight can undo this answer with an unknown.
    ask.unknownFloor = askSeq
    ask.decided = true
    ask.unknownReq = undefined
    unknownRuns.delete(chatKey)
  } else if (verdict === 'gone' && seq > ask.runFence && seq > ask.keptFloor && goneProof) {
    ask.goneProofs = recordGoneProof(ask.goneProofs, goneProof, false)
    if (ask.unknownReq && proofSatisfiesRequirement(goneProof, ask.unknownReq)) {
      ask.fence = askSeq
      ask.unknownFloor = askSeq
      ask.decided = true
      ask.unknownReq = undefined
      unknownRuns.delete(chatKey)
      noteKeptProviderRelayUnderNewerOrca(chatKey, false)
      resolvedLateGone = true
    }
  }
  ask.inFlight -= 1
  if (ask.inFlight <= 0) {
    asks.delete(chatKey)
    if (ask.decided) {
      cancelProviderRelayExitProbes(chatKey)
    }
  }
  return resolvedLateGone
}

/** The ask's run has not been closed, deleted, replaced, or proven kept by a newer ask. */
export function providerRelayRunAskAwaitsProof(chatKey: string, seq: number): boolean {
  const ask = asks.get(chatKey)
  return ask !== undefined && seq > ask.runFence && seq > ask.keptFloor
}

/** A concurrent ask on the same unfenced run already proved this relay gone at the needed proof level. */
export function providerRelayRunAskProvenGone(
  chatKey: string,
  seq: number,
  instance: string,
  relayId: string,
  requireTreeCloseProof: boolean,
  requireFresh: boolean
): ProviderRelayRunGoneProof | null {
  const ask = asks.get(chatKey)
  const proofs = ask && seq > ask.runFence ? ask.goneProofs : undefined
  if (!proofs) {
    return null
  }
  let best: ProviderRelayRunGoneProof | null = null
  for (const proof of proofs) {
    if (
      proof.instance === instance &&
      proof.relayId === relayId &&
      (!requireTreeCloseProof || proof.treeCloseProven) &&
      (!requireFresh || proof.fresh) &&
      (!best || RETENTION_RANK[proof.retention] > RETENTION_RANK[best.retention])
    ) {
      best = proof
    }
  }
  return best
}

/** No close, deletion or new run since the ask began (a newer answer about the same run is fine). */
export function providerRelayRunAskUnfenced(chatKey: string, seq: number): boolean {
  const ask = asks.get(chatKey)
  return ask !== undefined && seq > ask.fence
}

export function providerRelayRunAskCurrent(chatKey: string, seq: number): boolean {
  const ask = asks.get(chatKey)
  return ask !== undefined && seq > ask.floor
}

/** A newer refusal (`heldByOther` / `!usable`) fences older in-flight asks so they cannot republish a stale row. */
export function fenceOlderProviderRelayRunPlacements(chatKey: string, seq: number): void {
  const ask = asks.get(chatKey)
  if (ask && seq > ask.floor) {
    ask.fence = Math.max(ask.fence, seq - 1)
  }
}

/** The chat isn't open and nothing asks about it now: its undecided run is forgotten; asks in flight stand. */
export function forgetIdleProviderRelayRunVerdict(chatKey: string): void {
  if (!asks.has(chatKey)) {
    unknownRuns.delete(chatKey)
    noteKeptProviderRelayUnderNewerOrca(chatKey, false)
    cancelProviderRelayExitProbes(chatKey)
  }
}

/** Its chat closed or was deleted, or a new run replaced the one asked about. */
export function forgetProviderRelayRunVerdict(chatKey: string): void {
  unknownRuns.delete(chatKey)
  noteKeptProviderRelayUnderNewerOrca(chatKey, false)
  cancelProviderRelayExitProbes(chatKey)
  const ask = asks.get(chatKey)
  if (ask) {
    ask.floor = askSeq
    ask.fence = askSeq
    ask.runFence = askSeq
    ask.keptFloor = askSeq
    ask.decided = false
    ask.goneProofs = undefined
    ask.unknownReq = undefined
  }
}

/** Its daemon start couldn't say at the last ask; the host holds the chat until it can. */
export function providerRelayRunUnknown(chatKey: string): boolean {
  return unknownRuns.has(chatKey)
}
