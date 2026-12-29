import {
  basicCatalog,
  createA2UIEngine,
  getEnvelopeSurfaceId,
  type A2UIEngine,
  type Envelope,
  type UserAction
} from '@genui/a2ui-react-native'
import {
  compareA2uiTranscriptRanks,
  type A2uiTranscriptRank
} from '../../../../../src/shared/native-chat/a2ui/native-chat-a2ui-order'
import {
  a2uiModelPaths,
  a2uiReplaySlice,
  narrowAncestorReplayWrites,
  heldA2uiAfterDelete,
  maxA2uiRank,
  orderedA2uiEntries,
  precedesA2uiDelete,
  type A2uiOrderedEntry
} from '../../../../../src/shared/native-chat/a2ui/native-chat-a2ui-ordered-log'

// One engine per session: a later turn's updateComponents fence lands on the surface an earlier
// fence's host renders (the desktop's processor-registry mirror).
const engines = new Map<string, A2UIEngine>()
// A re-fed createSurface for a live surfaceId fails as one error envelope, so remounts and replays feed once.
const fedSources = new Set<string>()
// A virtualized transcript can mount an update fence while its create fence stays out of view;
// the engine rejects the update and the source is already claimed, so the envelope waits here
// until the create lands and the host's snapshot replay feeds it.
const pendingEnvelopes = new Map<string, PendingEnvelope[]>()

type PendingEnvelope = A2uiOrderedEntry<Envelope>

// Every envelope the session fed, per surface, in transcript order: the pending queue cannot
// order a live operation that arrives after a newer one, and the delete purge cannot tell the
// generation a held update describes from the one a replacement create starts. The delivered
// watermark is the highest rank the engine has applied; an append below it rebuilds the surface
// from the ordered log instead of landing its older value last.
const logs = new Map<string, Map<string, SessionLog>>()
let seq = 0

type SessionLog = {
  entries: A2uiOrderedEntry<Envelope>[]
  delivered: A2uiTranscriptRank | undefined
}

const narrowAccessors = {
  valueOf: (held: PendingEnvelope): unknown => held.value,
  rewrite: (held: PendingEnvelope, path: string, subtree: unknown): PendingEnvelope => ({
    ...held,
    value: {
      ...held.value,
      updateDataModel: {
        ...(held.value as { updateDataModel: Record<string, unknown> }).updateDataModel,
        path,
        value: subtree
      }
    } as Envelope
  })
}

const isDelete = (envelope: Envelope): boolean => 'deleteSurface' in envelope

function ensureLog(sessionId: string, surfaceId: string): SessionLog {
  let session = logs.get(sessionId)
  if (session === undefined) {
    session = new Map()
    logs.set(sessionId, session)
  }
  let log = session.get(surfaceId)
  if (log === undefined) {
    log = { entries: [], delivered: undefined }
    session.set(surfaceId, log)
  }
  return log
}

/** True when a delete the log already delivered ended the generation `order` belongs to: the
 *  entry's effect died with that generation, and replaying it would rebuild the current one. A
 *  delete sharing the watermark's rank still counts — a delete and its replacement create ride one
 *  fence, and the boundary is already delivered. */
function endedByDeliveredDelete(
  entries: readonly A2uiOrderedEntry<Envelope>[],
  delivered: A2uiTranscriptRank | undefined,
  order: A2uiTranscriptRank
): boolean {
  return (
    delivered !== undefined &&
    entries.some(
      (held) =>
        'deleteSurface' in held.value &&
        held.order !== undefined &&
        compareA2uiTranscriptRanks(held.order, order) > 0 &&
        compareA2uiTranscriptRanks(delivered, held.order) >= 0
    )
  )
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
 *  absent queued for the create that lands them, and a live operation ranked behind the delivered
 *  watermark rebuilding its surface from the ordered log. */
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
  const ahead = new Set<string>()
  let aheadRank: A2uiTranscriptRank | undefined
  // The batch's entries per surface: the slice keeps a delivered update only when it writes a
  // path the batch writes too, and the batch is this fence's feed.
  const addedFor = new Map<string, PendingEnvelope[]>()
  // Creates landing earlier in this batch make later operations on the surface live.
  const createdInBatch = new Set<string>()
  // Deletes landing earlier in the same batch: the create behind one installs once the delete
  // runs, so its installation cannot be judged on the pre-batch surface presence.
  const deletedInBatch = new Set<string>()
  let pending: PendingEnvelope[] = []
  for (const envelope of envelopes) {
    const surfaceId = getEnvelopeSurfaceId(envelope)
    if (surfaceId === null) {
      ready.push(envelope)
      continue
    }
    const log = ensureLog(sessionId, surfaceId)
    const entry: PendingEnvelope = { value: envelope, order, seq: seq++ }
    log.entries.push(entry)
    const added = addedFor.get(surfaceId)
    if (added === undefined) {
      addedFor.set(surfaceId, [entry])
    } else {
      added.push(entry)
    }
    if ('createSurface' in envelope) {
      if (order !== undefined && precedesA2uiDelete(log.entries, isDelete, order)) {
        // An older generation mounting after the delete that ended it: drop it from the log too,
        // or a later rebuild would replay the create it resurrects. The surface's liveness says
        // nothing here — an absent surface is where the obsolete create lands.
        log.entries = log.entries.filter((held) => held !== entry)
        continue
      }
      createdInBatch.add(surfaceId)
      // A create over a live surface fails as a duplicate: the log records the request, but only
      // an installed create counts as the replacement a later delete would supersede. A delete
      // earlier in the same batch removes the surface before the create runs.
      entry.installed = engine.getSurface(surfaceId) === undefined || deletedInBatch.has(surfaceId)
      ready.push(envelope)
    } else if (isDelete(envelope)) {
      deletedInBatch.add(surfaceId)
      // A delete of an absent surface is a generation boundary: the held updates ranked before
      // it die with the generation, the ones ranked after it belong to a replacement create,
      // and the queue's other surfaces are never this delete's concern. A replacement create
      // that mounted before the delete supersedes it the same way: applying the older delete
      // now would remove the surface the transcript keeps. A replacement create that mounted
      // and failed as a duplicate does not supersede it: the delete ends the old generation,
      // and the rejected create installs the new one with everything ranked after it.
      const laterCreates =
        order === undefined
          ? []
          : orderedA2uiEntries(log.entries).filter(
              (held) =>
                held !== entry &&
                'createSurface' in held.value &&
                held.order !== undefined &&
                compareA2uiTranscriptRanks(held.order, order) > 0
            )
      const superseded = laterCreates.some((held) => held.installed === true)
      const rejectedReplacement = order !== undefined && laterCreates.length > 0 && !superseded
      if (
        (engine.getSurface(surfaceId) === undefined && !createdInBatch.has(surfaceId)) ||
        superseded ||
        rejectedReplacement
      ) {
        const boundary = order ?? { space: 0, sequence: 0, index: 0 }
        const targets = (held: PendingEnvelope): boolean =>
          getEnvelopeSurfaceId(held.value) === surfaceId
        const keptPending = heldA2uiAfterDelete(pending, boundary, entry.seq, targets)
        pending = pending.filter((held) => keptPending.includes(held))
        const queue = pendingEnvelopes.get(sessionId)
        if (queue !== undefined) {
          const keptQueue = heldA2uiAfterDelete(queue, boundary, entry.seq, targets)
          pendingEnvelopes.set(
            sessionId,
            queue.filter((held) => keptQueue.includes(held))
          )
        }
        if (rejectedReplacement) {
          const generation = orderedA2uiEntries(log.entries).filter(
            (held) =>
              held.order !== undefined && compareA2uiTranscriptRanks(held.order, boundary) > 0
          )
          ready.push(envelope)
          ready.push(...generation.map((held) => held.value))
        }
        continue
      }
      ready.push(envelope)
    } else if (createdInBatch.has(surfaceId) || engine.getSurface(surfaceId) !== undefined) {
      if (
        order !== undefined &&
        log.delivered !== undefined &&
        compareA2uiTranscriptRanks(order, log.delivered) < 0
      ) {
        // A delete the log already delivered ended the generation this entry belongs to: its
        // effect died with that generation, and the replay would rebuild the current one.
        if (endedByDeliveredDelete(log.entries, log.delivered, order)) {
          continue
        }
        ahead.add(surfaceId)
        aheadRank =
          aheadRank === undefined || compareA2uiTranscriptRanks(order, aheadRank) < 0
            ? order
            : aheadRank
        continue
      }
      ready.push(envelope)
    } else {
      // An update that arrives after the delete that ended its generation queues onto the
      // replacement: the logged boundary rejects it before the enqueue, not after.
      if (order !== undefined && precedesA2uiDelete(log.entries, isDelete, order)) {
        continue
      }
      pending.push(entry)
    }
  }
  // One at a time: a duplicate create's error must not drop the batch's later valid operations.
  for (const envelope of ready) {
    engine.applyEnvelope(envelope)
  }
  if (aheadRank !== undefined) {
    for (const surfaceId of ahead) {
      const log = logs.get(sessionId)?.get(surfaceId)
      if (log === undefined) {
        continue
      }
      // The slice from the append's rank up, minus the delivered entries the batch cannot
      // order against: the leading create and the user's edited paths stay put.
      const sliced = a2uiReplaySlice(
        log.entries,
        aheadRank,
        log.delivered,
        addedFor.get(surfaceId) ?? [],
        {
          modelPaths: (held) => a2uiModelPaths(held.value),
          isBoundary: (held) => 'createSurface' in held.value || 'deleteSurface' in held.value,
          isCreate: (held) => 'createSurface' in held.value,
          valueOf: (held) => held.value
        }
      )
      const replayed = narrowAncestorReplayWrites(
        sliced,
        addedFor.get(surfaceId) ?? [],
        narrowAccessors
      )
      const replay = replayed.map((held) => held.value)
      if (replay.length > 0) {
        engine.applyEnvelopes(replay)
        // A create in the replay installs its generation: the flag the later delete reads.
        for (const held of replayed) {
          if ('createSurface' in held.value) {
            held.installed = true
          }
        }
      }
      for (const held of log.entries) {
        if (held.order !== undefined) {
          log.delivered = maxA2uiRank(log.delivered, held.order)
        }
      }
    }
  }
  for (const envelope of ready) {
    const surfaceId = getEnvelopeSurfaceId(envelope)
    if (surfaceId === null || order === undefined) {
      continue
    }
    const log = logs.get(sessionId)?.get(surfaceId)
    if (log !== undefined) {
      log.delivered = maxA2uiRank(log.delivered, order)
    }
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
    live.has(getEnvelopeSurfaceId(entry.value) ?? '')
  const bySurface = new Map<string, PendingEnvelope[]>()
  for (const entry of queue) {
    if (!landed(entry)) {
      continue
    }
    const surfaceId = getEnvelopeSurfaceId(entry.value) ?? ''
    const batch = bySurface.get(surfaceId)
    if (batch === undefined) {
      bySurface.set(surfaceId, [entry])
    } else {
      batch.push(entry)
    }
  }
  if (bySurface.size === 0) {
    return
  }
  // The replay reconciles with the delivered history: a live update that landed between the
  // queueing and this replay must not be overwritten by the queued older write.
  const replayed = new Set<PendingEnvelope>()
  const replay: Envelope[] = []
  for (const [surfaceId, batch] of bySurface) {
    const ordered = orderedA2uiEntries(batch)
    const log = logs.get(sessionId)?.get(surfaceId)
    let minRank: A2uiTranscriptRank | undefined
    for (const entry of ordered) {
      if (
        entry.order !== undefined &&
        (minRank === undefined || compareA2uiTranscriptRanks(entry.order, minRank) < 0)
      ) {
        minRank = entry.order
      }
    }
    const slice =
      minRank === undefined || log === undefined
        ? ordered
        : a2uiReplaySlice(log.entries, minRank, log.delivered, ordered, {
            modelPaths: (held) => a2uiModelPaths(held.value),
            isBoundary: (held) => 'createSurface' in held.value || 'deleteSurface' in held.value,
            isCreate: (held) => 'createSurface' in held.value,
            valueOf: (held) => held.value
          })
    const narrowed = narrowAncestorReplayWrites(slice, ordered, narrowAccessors)
    for (const entry of narrowed) {
      if (!landed(entry) || replayed.has(entry)) {
        continue
      }
      replayed.add(entry)
      replay.push(entry.value)
      if (entry.order !== undefined && log !== undefined) {
        log.delivered = maxA2uiRank(log.delivered, entry.order)
      }
    }
  }
  const remaining = queue.filter((entry) => !replayed.has(entry))
  if (replay.length === 0) {
    return
  }
  if (remaining.length === 0) {
    pendingEnvelopes.delete(sessionId)
  } else {
    pendingEnvelopes.set(sessionId, remaining)
  }
  // Errors drop: the surface exists now, so a second failure is a real validation error.
  engine.applyEnvelopes(replay)
  // A create in the replay installs its generation: the flag the later delete reads.
  for (const entry of replayed) {
    if ('createSurface' in entry.value) {
      entry.installed = true
    }
  }
}

export function releaseMobileA2uiSession(sessionId: string | null): void {
  if (sessionId === null) {
    return
  }
  engines.get(sessionId)?.reset()
  engines.delete(sessionId)
  pendingEnvelopes.delete(sessionId)
  logs.delete(sessionId)
  for (const key of fedSources) {
    if (key.startsWith(`${sessionId}|`)) {
      fedSources.delete(key)
    }
  }
}
