import {
  basicCatalog,
  createA2UIEngine,
  getEnvelopeSurfaceId,
  type A2UIEngine,
  type Envelope,
  type UserAction
} from '@genui/a2ui-react-native'
import {
  sortA2uiTranscriptOrder,
  type A2uiTranscriptRank
} from '../../../../../src/shared/native-chat/a2ui/native-chat-a2ui-order'

// One engine per session: a later turn's updateComponents fence lands on the surface an earlier
// fence's host renders (the desktop's processor-registry mirror).
const engines = new Map<string, A2UIEngine>()
// A re-fed createSurface for a live surfaceId fails as one error envelope, so remounts and replays feed once.
const fedSources = new Set<string>()
// A virtualized transcript can mount an update fence while its create fence stays out of view;
// the engine rejects the update and the source is already claimed, so the envelope waits here
// until the create lands and the host's snapshot replay feeds it. Entries carry the row's
// transcript order: updates that mounted out of sequence replay in transcript order.
const pendingEnvelopes = new Map<string, PendingEnvelope[]>()
let pendingSeq = 0

type PendingEnvelope = {
  envelope: Envelope
  order: A2uiTranscriptRank | undefined
  seq: number
}

export function getMobileA2uiEngine(
  sessionId: string,
  onUserAction: (action: UserAction) => void
): A2UIEngine {
  const existing = engines.get(sessionId)
  if (existing) {
    return existing
  }
  const engine = createA2UIEngine({ catalogs: [basicCatalog], onUserAction })
  engines.set(sessionId, engine)
  return engine
}

/** True the first time a key is claimed; the release clears the session's keys so a remount re-feeds. */
export function claimFedSource(key: string): boolean {
  if (fedSources.has(key)) {
    return false
  }
  fedSources.add(key)
  return true
}

/** Feed one source's envelopes: creates and live-surface operations now, updates whose surface is
 *  absent queued for the create that lands them. A delete of an absent surface is a no-op that
 *  also drops the queue's pending envelopes for it, so a later create starts fresh. */
export function feedMobileA2uiEnvelopes(
  sessionId: string,
  envelopes: Envelope[],
  order: A2uiTranscriptRank | undefined
): void {
  const engine = engines.get(sessionId)
  if (engine === undefined) {
    return
  }
  const ready: Envelope[] = []
  // Creates landing earlier in this batch make later operations on the surface live.
  const createdInBatch = new Set<string>()
  let pending: PendingEnvelope[] = []
  for (const envelope of envelopes) {
    const surfaceId = getEnvelopeSurfaceId(envelope)
    if (surfaceId === null) {
      ready.push(envelope)
    } else if ('createSurface' in envelope) {
      createdInBatch.add(surfaceId)
      ready.push(envelope)
    } else if (createdInBatch.has(surfaceId) || engine.getSurface(surfaceId) !== undefined) {
      ready.push(envelope)
    } else if ('deleteSurface' in envelope) {
      const dropped = (queued: PendingEnvelope): boolean =>
        getEnvelopeSurfaceId(queued.envelope) !== surfaceId
      pending = pending.filter(dropped)
      const queue = pendingEnvelopes.get(sessionId)
      if (queue !== undefined) {
        pendingEnvelopes.set(sessionId, queue.filter(dropped))
      }
    } else {
      pending.push({ envelope, order, seq: pendingSeq++ })
    }
  }
  if (ready.length > 0) {
    engine.applyEnvelopes(ready)
  }
  if (pending.length > 0) {
    const queue = pendingEnvelopes.get(sessionId) ?? []
    queue.push(...pending)
    pendingEnvelopes.set(sessionId, queue)
  }
}

/** Feed the queued envelopes whose surface has landed; the host calls it when the snapshot changes. */
export function replayPendingMobileA2uiEnvelopes(sessionId: string): void {
  const engine = engines.get(sessionId)
  const queue = pendingEnvelopes.get(sessionId)
  if (engine === undefined || queue === undefined || queue.length === 0) {
    return
  }
  const live = new Set(engine.getSnapshot().surfaceIds)
  const landed = (entry: PendingEnvelope): boolean =>
    live.has(getEnvelopeSurfaceId(entry.envelope) ?? '')
  const ordered = sortA2uiTranscriptOrder(queue, (entry) => entry.order)
  const replay = ordered.filter(landed).map((entry) => entry.envelope)
  if (replay.length === 0) {
    return
  }
  const remaining = ordered.filter((entry) => !landed(entry))
  if (remaining.length === 0) {
    pendingEnvelopes.delete(sessionId)
  } else {
    pendingEnvelopes.set(sessionId, remaining)
  }
  // Errors drop: the surface exists now, so a second failure is a real validation error.
  engine.applyEnvelopes(replay)
}

export function releaseMobileA2uiSession(sessionId: string | null): void {
  if (sessionId === null) {
    return
  }
  engines.get(sessionId)?.reset()
  engines.delete(sessionId)
  pendingEnvelopes.delete(sessionId)
  for (const key of fedSources) {
    if (key.startsWith(`${sessionId}|`)) {
      fedSources.delete(key)
    }
  }
}
