// One MessageProcessor per session: surfaces live longer than the message that created them, so a
// later turn's updateComponents lands on the surface an earlier message's host renders.
import { renderMarkdown } from '@a2ui/markdown-it'
import {
  MessageProcessor,
  basicCatalog,
  injectBasicCatalogStyles,
  setMarkdownRenderer,
  type ActionPayload
} from '@a2ui/web_core/v1_0'
import type { ReactCatalogComponent } from '@a2ui/react'
import {
  A2uiOperationKeys,
  type A2uiWireMessage
} from '../../../../../../shared/native-chat/a2ui/native-chat-a2ui-schemas'
import {
  compareA2uiTranscriptRanks,
  type A2uiTranscriptRank
} from '#shared/native-chat/a2ui/native-chat-a2ui-order'
import {
  a2uiModelPaths,
  a2uiReplaySlice,
  narrowAncestorReplayWrites,
  heldA2uiAfterDelete,
  maxA2uiRank,
  orderedA2uiEntries,
  precedesA2uiDelete,
  type A2uiOrderedEntry
} from '#shared/native-chat/a2ui/native-chat-a2ui-ordered-log'
import { releaseA2uiAtomSession } from './native-chat-a2ui-atom-surfaces'

// react types its catalog entries against zod 4 (the root's), web_core's catalog against zod 3; the
// any bridge is that seam, not a loosening of either.
// oxlint-disable-next-line typescript/no-explicit-any -- zod 3 (web_core) meets zod 4 (react's peer, resolved to root).
type LooseCatalogComponent = ReactCatalogComponent<any>

const processors = new Map<string, MessageProcessor<LooseCatalogComponent>>()
// A re-fed createSurface for a live surfaceId fails as one error envelope, so remounts and replays feed once.
const fedSources = new Set<string>()
// The processor's handler delegates here, so the sender a render installed last is the one an action reaches.
const actionSenders = new Map<string, (payload: ActionPayload) => void>()
// A virtualized transcript can mount an update fence while its create fence stays out of view;
// the processor rejects the update and the source is already claimed, so the message waits here
// until the create lands and the processor's creation event replays it. Entries carry the row's
// transcript order: updates that mounted out of sequence replay in transcript order.
const pendingMessages = new Map<string, PendingUpdate[]>()

// Every message the session fed, per surface, in transcript order: the pending queue cannot
// order a live operation that arrives after a newer one, and the delete purge cannot tell the
// generation a held update describes from the one a replacement create starts. The delivered
// watermark is the highest rank the processor has applied; an append below it rebuilds the
// surface from the ordered log instead of landing its older value last.
const logs = new Map<string, Map<string, SessionLog>>()
let seq = 0

type SessionLog = {
  entries: A2uiOrderedEntry<A2uiWireMessage>[]
  delivered: A2uiTranscriptRank | undefined
}

type PendingUpdate = A2uiOrderedEntry<A2uiWireMessage>

const narrowAccessors = {
  valueOf: (held: PendingUpdate): unknown => held.value,
  rewrite: (held: PendingUpdate, path: string, subtree: unknown): PendingUpdate => ({
    ...held,
    value: {
      ...held.value,
      updateDataModel: {
        ...(held.value as { updateDataModel: Record<string, unknown> }).updateDataModel,
        path,
        value: subtree
      }
    } as A2uiWireMessage
  })
}

const isDeleteMessage = (message: A2uiWireMessage): boolean => 'deleteSurface' in message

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
let basicsInitialized = false

/** The catalog's styles and its markdown renderer are page-wide; the first processor pays for them. */
function initA2uiBasics(): void {
  if (basicsInitialized) {
    return
  }
  basicsInitialized = true
  injectBasicCatalogStyles()
  setMarkdownRenderer(renderMarkdown)
}

export function getA2uiProcessor(sessionId: string): MessageProcessor<LooseCatalogComponent> {
  const existing = processors.get(sessionId)
  if (existing) {
    return existing
  }
  initA2uiBasics()
  const processor = new MessageProcessor<LooseCatalogComponent>([basicCatalog], (payload) =>
    actionSenders.get(sessionId)?.(payload)
  )
  processors.set(sessionId, processor)
  // Registered before any host's subscription, so a replayed update lands before the host's bump.
  // The create op keeps applying its own payload after this event, so the replay waits a microtask.
  processor.onSurfaceCreated((surface) => {
    queueMicrotask(() => {
      // A release between the scheduling and the run hands the session ID to a fresh
      // processor: the retired callback must not drain its queue.
      if (processors.get(sessionId) !== processor) {
        return
      }
      const queue = pendingMessages.get(sessionId)
      if (queue === undefined || queue.length === 0) {
        return
      }
      const log = logs.get(sessionId)?.get(surface.id)
      const ordered = orderedA2uiEntries(queue)
      const batch = ordered.filter((entry) => targetSurfaceId(entry.value) === surface.id)
      // The replay reconciles with the delivered history: a live update that landed between the
      // queueing and this microtask must not be overwritten by the queued older write.
      let minRank: A2uiTranscriptRank | undefined
      for (const entry of batch) {
        if (
          entry.order !== undefined &&
          (minRank === undefined || compareA2uiTranscriptRanks(entry.order, minRank) < 0)
        ) {
          minRank = entry.order
        }
      }
      const sliced =
        minRank === undefined || log === undefined
          ? batch
          : a2uiReplaySlice(log.entries, minRank, log.delivered, batch, {
              modelPaths: (held) => a2uiModelPaths(held.value),
              isBoundary: (held) => 'createSurface' in held.value || 'deleteSurface' in held.value,
              isCreate: (held) => 'createSurface' in held.value,
              valueOf: (held) => held.value
            })
      // The installed create's generation boundary: a queued write ranked before it described the
      // generation it replaced, and the creation replay would apply that older value to the
      // replacement. Updates that follow the create — including the ones later in its own fence —
      // still replay.
      const installedCreate = log === undefined ? undefined : latestInstalledA2uiCreate(log.entries)
      const generationSliced =
        installedCreate === undefined || installedCreate.order === undefined
          ? sliced
          : heldA2uiAfterDelete(sliced, installedCreate.order, installedCreate.seq, () => true)
      const replayed = narrowAncestorReplayWrites(generationSliced, batch, narrowAccessors)
      const replaySet = new Set(replayed)
      const replay: A2uiWireMessage[] = []
      const remaining: PendingUpdate[] = []
      // The slice order, not the queue order: a delivered write the slice retained rides the
      // replay after the queued older write, so the newer value stays last.
      for (const held of replayed) {
        replay.push(held.value)
        if (held.order !== undefined && log !== undefined) {
          log.delivered = maxA2uiRank(log.delivered, held.order)
        }
      }
      for (const entry of ordered) {
        if (targetSurfaceId(entry.value) !== surface.id) {
          remaining.push(entry)
          continue
        }
        if (replaySet.has(entry)) {
          continue
        }
        // A queued write the generation filter dropped described the generation the installed
        // create replaced: it dies with that generation instead of re-queueing.
        if (
          installedCreate === undefined ||
          installedCreate.order === undefined ||
          heldA2uiAfterDelete([entry], installedCreate.order, installedCreate.seq, () => true)
            .length > 0
        ) {
          remaining.push(entry)
        }
      }
      if (remaining.length === 0) {
        pendingMessages.delete(sessionId)
      } else {
        pendingMessages.set(sessionId, remaining)
      }
      // Errors drop: the surface exists now, so a second failure is a real validation error.
      if (replay.length > 0) {
        processor.processMessagesWithErrors(replay)
        // A create in the replay installs its generation: the flag the later delete reads.
        for (const held of replayed) {
          if ('createSurface' in held.value) {
            held.installed = true
          }
        }
      }
    })
  })
  return processor
}

/** True when a delete the log already delivered ended the generation `order` belongs to: the
 *  entry's effect died with that generation, and replaying it would rebuild the current one. A
 *  delete sharing the watermark's rank still counts — a delete and its replacement create ride one
 *  fence, and the boundary is already delivered. */
function endedByDeliveredDelete(
  entries: readonly A2uiOrderedEntry<A2uiWireMessage>[],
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

/** The create that installed the current generation: the latest installed create by rank. The
 *  queued writes ranked before it described the generation it replaced. */
function latestInstalledA2uiCreate(
  entries: readonly A2uiOrderedEntry<A2uiWireMessage>[]
): A2uiOrderedEntry<A2uiWireMessage> | undefined {
  let latest: A2uiOrderedEntry<A2uiWireMessage> | undefined
  for (const held of entries) {
    if (!('createSurface' in held.value) || held.installed !== true) {
      continue
    }
    if (
      latest === undefined ||
      (held.order !== undefined &&
        (latest.order === undefined || compareA2uiTranscriptRanks(held.order, latest.order) > 0))
    ) {
      latest = held
    }
  }
  return latest
}

export function targetSurfaceId(message: A2uiWireMessage): string | undefined {
  // The wire's index signatures keep a bare property access at unknown; the cast re-types the
  // four operation payloads, each of which names a surfaceId.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every message member declares exactly one operation key with a surfaceId (the schema enforces it).
  const operations = message as Partial<
    Record<(typeof A2uiOperationKeys)[number], { surfaceId: string }>
  >
  for (const key of A2uiOperationKeys) {
    const operation = operations[key]
    if (operation !== undefined) {
      return operation.surfaceId
    }
  }
  return undefined
}

/** Feed one source's messages: creates and live-surface operations now, updates whose surface is
 *  absent queued for the create that lands them. A delete of an absent surface is a no-op that
 *  also drops the queue's pending messages for it, so a later create starts fresh. */
export function feedA2uiMessages(
  sessionId: string,
  messages: readonly A2uiWireMessage[],
  order: A2uiTranscriptRank | undefined
): void {
  const processor = processors.get(sessionId)
  if (processor === undefined) {
    return
  }
  const ready: A2uiWireMessage[] = []
  const ahead = new Set<string>()
  let aheadRank: A2uiTranscriptRank | undefined
  // The batch's entries per surface: the slice keeps a delivered update only when it writes a
  // path the batch writes too, and the batch is this fence's feed.
  const addedFor = new Map<string, PendingUpdate[]>()
  // Creates landing earlier in this batch make later operations on the surface live.
  const createdInBatch = new Set<string>()
  // Deletes landing earlier in the same batch: the create behind one installs once the delete
  // runs, so its installation cannot be judged on the pre-batch surface presence.
  const deletedInBatch = new Set<string>()
  let pending: PendingUpdate[] = []
  const queue = (): void => {
    if (pending.length > 0) {
      const current = pendingMessages.get(sessionId) ?? []
      current.push(...pending)
      pendingMessages.set(sessionId, current)
    }
  }
  for (const message of messages) {
    const surfaceId = targetSurfaceId(message)
    if (surfaceId === undefined) {
      ready.push(message)
      continue
    }
    const log = ensureLog(sessionId, surfaceId)
    const entry: PendingUpdate = { value: message, order, seq: seq++ }
    log.entries.push(entry)
    const added = addedFor.get(surfaceId)
    if (added === undefined) {
      addedFor.set(surfaceId, [entry])
    } else {
      added.push(entry)
    }
    if ('createSurface' in message) {
      if (order !== undefined && precedesA2uiDelete(log.entries, isDeleteMessage, order)) {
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
      entry.installed =
        processor.getSurface(surfaceId) === undefined || deletedInBatch.has(surfaceId)
      ready.push(message)
    } else if ('deleteSurface' in message) {
      deletedInBatch.add(surfaceId)
      // A delete of an absent surface is a generation boundary: the held messages ranked before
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
        (processor.getSurface(surfaceId) === undefined && !createdInBatch.has(surfaceId)) ||
        superseded ||
        rejectedReplacement
      ) {
        const boundary = order ?? { space: 0, sequence: 0, index: 0 }
        const targets = (held: PendingUpdate): boolean => targetSurfaceId(held.value) === surfaceId
        const keptPending = heldA2uiAfterDelete(pending, boundary, entry.seq, targets)
        pending = pending.filter((held) => keptPending.includes(held))
        const current = pendingMessages.get(sessionId)
        if (current !== undefined) {
          const keptQueue = heldA2uiAfterDelete(current, boundary, entry.seq, targets)
          pendingMessages.set(
            sessionId,
            current.filter((held) => keptQueue.includes(held))
          )
        }
        if (rejectedReplacement) {
          const generation = orderedA2uiEntries(log.entries).filter(
            (held) =>
              held.order !== undefined && compareA2uiTranscriptRanks(held.order, boundary) > 0
          )
          ready.push(message)
          ready.push(...generation.map((held) => held.value))
        }
        continue
      }
      ready.push(message)
    } else if (createdInBatch.has(surfaceId) || processor.getSurface(surfaceId) !== undefined) {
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
      ready.push(message)
    } else {
      // An update that arrives after the delete that ended its generation queues onto the
      // replacement: the logged boundary rejects it before the enqueue, not after.
      if (order !== undefined && precedesA2uiDelete(log.entries, isDeleteMessage, order)) {
        continue
      }
      pending.push(entry)
    }
  }
  if (ready.length > 0) {
    processor.processMessagesWithErrors(ready)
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
        processor.processMessagesWithErrors(replay)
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
  if (order !== undefined) {
    for (const message of ready) {
      const surfaceId = targetSurfaceId(message)
      const log = surfaceId === undefined ? undefined : logs.get(sessionId)?.get(surfaceId)
      if (log !== undefined) {
        log.delivered = maxA2uiRank(log.delivered, order)
      }
    }
  }
  queue()
}

export function setA2uiActionSender(
  sessionId: string,
  sender: (payload: ActionPayload) => void
): void {
  actionSenders.set(sessionId, sender)
}

/** True the first time a key is claimed; the release clears the session's keys so a remount re-feeds. */
export function claimFedSource(key: string): boolean {
  if (fedSources.has(key)) {
    return false
  }
  fedSources.add(key)
  return true
}

export function releaseA2uiSession(sessionId: string): void {
  processors.get(sessionId)?.dispose()
  processors.delete(sessionId)
  actionSenders.delete(sessionId)
  pendingMessages.delete(sessionId)
  logs.delete(sessionId)
  releaseA2uiAtomSession(sessionId)
  for (const key of fedSources) {
    if (key.startsWith(`${sessionId}|`)) {
      fedSources.delete(key)
    }
  }
}
