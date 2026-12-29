// One wire-message log per atoms surface, per session: a surface outlives the fence that created
// it, and a virtualized transcript can mount an update fence while the create fence stays out of
// view. The frame reads its log when it registers; every later append is forwarded to the live
// frames as the tool-result notification the bundle's view protocol paints from.
//
// Two cross-fence corrections ride the same session state. A data-only update whose create fence
// has not mounted yet waits here instead of vanishing — the native processor's pending queue
// covers its own log, not this one — and every append carries the transcript order of its row, so
// updates that mount out of sequence replay in transcript order. The session also records which
// surfaces an atoms fence selected: a later updateComponents can add an atom to a surface created
// with basics only, and the create fence's host switches carriers on it.
import type { A2uiWireMessage } from '#shared/native-chat/a2ui/native-chat-a2ui-schemas'
import { messageHasA2uiExtensionComponent } from '#shared/native-chat/a2ui/native-chat-a2ui-atoms'
import {
  compareA2uiTranscriptRanks,
  type A2uiTranscriptRank
} from '#shared/native-chat/a2ui/native-chat-a2ui-order'
import {
  a2uiModelPaths,
  a2uiReplaySlice,
  heldA2uiAfterDelete,
  narrowAncestorReplayWrites,
  orderedA2uiEntries
} from '#shared/native-chat/a2ui/native-chat-a2ui-ordered-log'
import { targetSurfaceId } from './native-chat-a2ui-processor-registry'
import { releaseA2uiConnectSession } from './a2ui-connect-guard'

export type A2uiAtomFrameHandle = {
  /** The frame's own feed: its host's setToolCall, which paints once the document initialized. */
  feed: (messages: readonly A2uiWireMessage[]) => void
  /** The frame's raw link post: a tool-result the running document is ready to paint. */
  post: (message: unknown) => void
}

type Entry = {
  message: A2uiWireMessage
  /** The row's transcript rank, when its host knew one; arrival order breaks ties. */
  order: A2uiTranscriptRank | undefined
  seq: number
}

type SurfaceLog = {
  entries: Entry[]
  frames: Set<A2uiAtomFrameHandle>
  /** Frames that registered against an empty log; the next append feeds them. */
  waiters: Set<A2uiAtomFrameHandle>
  /** The highest rank the frames applied; an append below it replays the whole log. */
  deliveredOrder: A2uiTranscriptRank | undefined
}

const sessions = new Map<string, Map<string, SurfaceLog>>()
// Updates whose create fence has not mounted yet; the create releases them into the log.
const heldData = new Map<string, Map<string, Entry[]>>()
// Which surfaces an atoms fence selected, per session: a later updateComponents can add an atom
// to a surface created with basics only, and the create fence's host switches carriers on it.
// Swapped immutably so the set's identity is the change subscribers watch.
const selections = new Map<string, ReadonlySet<string>>()
const selectionListeners = new Map<string, Set<() => void>>()
let appendSeq = 0

const NO_ATOMS: ReadonlySet<string> = new Set()

/** The view-protocol tool-result envelope carrying a surface's messages. */
export function a2uiToolResult(messages: readonly A2uiWireMessage[]): unknown {
  return {
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: { structuredContent: { messages } }
  }
}

// The narrow accessors for this file's message-shaped entries: a retained ancestor write becomes
// a message at each batch path it overlaps, carrying only that subtree.
const narrowAccessors = {
  valueOf: (entry: Entry): unknown => entry.message,
  rewrite: (entry: Entry, path: string, subtree: unknown): Entry => ({
    ...entry,
    message: {
      ...entry.message,
      updateDataModel: {
        ...(entry.message as { updateDataModel: Record<string, unknown> }).updateDataModel,
        path,
        value: subtree
      }
    } as A2uiWireMessage
  })
}

function ensureLog(session: Map<string, SurfaceLog>, surfaceId: string): SurfaceLog {
  let log = session.get(surfaceId)
  if (log === undefined) {
    log = {
      entries: [],
      frames: new Set(),
      waiters: new Set(),
      deliveredOrder: undefined
    }
    session.set(surfaceId, log)
  }
  return log
}

function ensureSession(sessionId: string): Map<string, SurfaceLog> {
  let session = sessions.get(sessionId)
  if (session === undefined) {
    session = new Map()
    sessions.set(sessionId, session)
  }
  return session
}

function markA2uiAtomsSelection(sessionId: string, surfaceId: string): void {
  const current = selections.get(sessionId)
  if (current?.has(surfaceId)) {
    return
  }
  const next = new Set(current ?? [])
  next.add(surfaceId)
  selections.set(sessionId, next)
  for (const listener of selectionListeners.get(sessionId) ?? []) {
    listener()
  }
}

/** The surfaces an atoms fence selected this session, for the hosts that split carriers. */
export function getA2uiAtomsSelection(sessionId: string): ReadonlySet<string> {
  return selections.get(sessionId) ?? NO_ATOMS
}

export function subscribeA2uiAtomsSelection(sessionId: string, listener: () => void): () => void {
  let listeners = selectionListeners.get(sessionId)
  if (listeners === undefined) {
    listeners = new Set()
    selectionListeners.set(sessionId, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners?.delete(listener)
  }
}

/** The live model an unmounting frame handed over, before its generation or session goes. The
 *  rank is the delivered watermark at save time: agent writes recorded after it replay over the
 *  restore instead of under it. The seq is the log counter at save time: entries discovered
 *  after it carry model values the snapshot never saw, and the restore yields their paths. */
type ClientModel = {
  model: unknown
  rank: A2uiTranscriptRank | undefined
  seq: number
  /** Bumped per save: a frame compares the snapshot it fed against the current one. */
  version: number
}

const clientModels = new Map<string, Map<string, ClientModel>>()
// Bumped when a session retires: a delayed snapshot from a retired generation must not
// resurrect the models the release just cleared.
const sessionGenerations = new Map<string, number>()
let saveVersion = 0

export function saveA2uiClientModel(
  sessionId: string,
  surfaceId: string,
  model: unknown,
  rank: A2uiTranscriptRank | undefined,
  generation: number
): void {
  if (model === undefined || (sessionGenerations.get(sessionId) ?? 0) !== generation) {
    return
  }
  let models = clientModels.get(sessionId)
  if (models === undefined) {
    models = new Map()
    clientModels.set(sessionId, models)
  }
  models.set(surfaceId, { model, rank, seq: appendSeq, version: saveVersion++ })
}

export function a2uiClientModel(sessionId: string, surfaceId: string): ClientModel | undefined {
  return clientModels.get(sessionId)?.get(surfaceId)
}

export function a2uiSessionGeneration(sessionId: string): number {
  return sessionGenerations.get(sessionId) ?? 0
}

export function a2uiDeliveredRank(
  sessionId: string,
  surfaceId: string
): A2uiTranscriptRank | undefined {
  return sessions.get(sessionId)?.get(surfaceId)?.deliveredOrder
}

/** The full feed against the current snapshot: the ordered log spliced with the saved client
 *  model. A frame whose buffered replay was spliced against an older departing snapshot rebuilds
 *  it with this at initialization. */
export function a2uiSpliceFeed(sessionId: string, surfaceId: string): A2uiWireMessage[] {
  const log = sessions.get(sessionId)?.get(surfaceId)
  return log === undefined ? [] : splicedFeed(sessionId, surfaceId, log.entries)
}

/**
 * The messages a full feed carries: the ordered log with the saved client model spliced at its
 * rank, so the restore lands between the agent writes it must survive and the ones it must not
 * overwrite. Without a saved model, the plain ordered feed.
 */
function splicedFeed(sessionId: string, surfaceId: string, entries: Entry[]): A2uiWireMessage[] {
  const ordered = orderedA2uiEntries(entries)
  const saved = clientModels.get(sessionId)?.get(surfaceId)
  if (saved === undefined) {
    return ordered.map((entry) => entry.message)
  }
  const before: A2uiWireMessage[] = []
  const after: A2uiWireMessage[] = []
  for (const entry of ordered) {
    if (
      entry.order !== undefined &&
      saved.rank !== undefined &&
      compareA2uiTranscriptRanks(entry.order, saved.rank) > 0
    ) {
      after.push(entry.message)
    } else {
      before.push(entry.message)
    }
  }
  // Out-of-order mounting can discover entries the snapshot never saw, ranked below it: their
  // paths leave the restore's model so the restore cannot overwrite the values they carry.
  const discovered = ordered.filter(
    (entry) => entry.seq >= saved.seq && a2uiModelPaths(entry.message).length > 0
  )
  const restore: A2uiWireMessage = {
    version: '1.0',
    updateDataModel: {
      surfaceId,
      path: '/',
      value: discovered.length > 0 ? prunePaths(saved.model, discovered) : saved.model
    }
  }
  return [...before, restore, ...after]
}

/** The saved model with each discovered write's path removed, nested walks included. */
function prunePaths(model: unknown, discovered: readonly Entry[]): unknown {
  if (typeof model !== 'object' || model === null || Array.isArray(model)) {
    return model
  }
  const pruned: Record<string, unknown> = { ...(model as Record<string, unknown>) }
  for (const entry of discovered) {
    for (const path of a2uiModelPaths(entry.message)) {
      const segments = path
        .split('/')
        .map((segment) => segment.replace(/~1/g, '/').replace(/~0/g, '~'))
      if (segments[0] === '') {
        segments.shift()
      }
      if (segments.length === 0) {
        return {}
      }
      if (segments.every((segment) => segment === '')) {
        return {}
      }
      let current: Record<string, unknown> = pruned
      let landed = true
      for (const segment of segments.slice(0, -1)) {
        if (
          !Object.hasOwn(current, segment) ||
          typeof current[segment] !== 'object' ||
          current[segment] === null
        ) {
          landed = false
          break
        }
        // Copy the level before deleting from it: the saved model must stay whole. An array branch
        // copies as an array — an object spread would key it numerically and the root restore would
        // write the changed type back.
        const child = current[segment]
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the segment is unknown JSON; the Record spread copies the object branch, non-objects spread to {} as before.
        const copy = Array.isArray(child) ? [...child] : { ...(child as Record<string, unknown>) }
        current[segment] = copy
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the walk descends through the copy; an array segment indexes like an object.
        current = copy as Record<string, unknown>
      }
      const last = segments.at(-1) as string
      if (landed && Object.hasOwn(current, last)) {
        delete current[last]
      }
    }
  }
  return pruned
}

/**
 * A frame for `surfaceId` comes up: it feeds from the log at once, or waits for the append that
 * lands it. The unregister it returns drops it from both.
 */
export function registerA2uiAtomFrame(
  sessionId: string,
  surfaceId: string,
  handle: A2uiAtomFrameHandle
): () => void {
  const entry = ensureLog(ensureSession(sessionId), surfaceId)
  entry.frames.add(handle)
  if (entry.entries.length > 0) {
    handle.feed(splicedFeed(sessionId, surfaceId, entry.entries))
    return () => entry.frames.delete(handle)
  }
  entry.waiters.add(handle)
  return () => {
    entry.frames.delete(handle)
    entry.waiters.delete(handle)
  }
}

/**
 * Record one fence's messages: every message of a surface this session logged, every message of
 * a surface its own create names, and every message carrying atoms components. A data-only
 * message for a surface never seen created waits in `heldData` until that create lands.
 */
export function recordA2uiAtomFence(
  sessionId: string,
  messages: readonly A2uiWireMessage[],
  order: A2uiTranscriptRank | undefined
): void {
  const session = ensureSession(sessionId)
  const appended = new Map<string, Entry[]>()
  for (const message of messages) {
    const surfaceId = targetSurfaceId(message)
    if (surfaceId === undefined) {
      continue
    }
    const extension = messageHasA2uiExtensionComponent(message)
    const entry: Entry = { message, order, seq: appendSeq++ }
    const push = (pushed: Entry): void => {
      const queue = appended.get(surfaceId)
      if (queue === undefined) {
        appended.set(surfaceId, [pushed])
      } else {
        queue.push(pushed)
      }
    }
    if ('createSurface' in message) {
      const log = ensureLog(session, surfaceId)
      log.entries.push(entry)
      if (extension) {
        markA2uiAtomsSelection(sessionId, surfaceId)
      }
      const held = heldData.get(sessionId)?.get(surfaceId)
      if (held !== undefined) {
        heldData.get(sessionId)?.delete(surfaceId)
        log.entries.push(...orderedA2uiEntries(held))
        for (const heldEntry of held) {
          push(heldEntry)
        }
      }
      push(entry)
      continue
    }
    if (extension) {
      markA2uiAtomsSelection(sessionId, surfaceId)
    }
    if (session.has(surfaceId) || extension) {
      ensureLog(session, surfaceId).entries.push(entry)
      push(entry)
    } else if ('deleteSurface' in message) {
      // A delete of an absent surface is a generation boundary: the held updates ranked before
      // it die with the generation, the ones ranked after it belong to a replacement create,
      // and the delete rides the log — the ordered replay ends where the transcript ended.
      const held = heldData.get(sessionId)?.get(surfaceId)
      if (held !== undefined) {
        heldData.get(sessionId)?.set(
          surfaceId,
          heldA2uiAfterDelete(
            held,
            order ?? { space: 0, sequence: 0, index: 0 },
            entry.seq,
            () => true
          )
        )
      }
      // The delete ends the generation the client edits described: the remount starts fresh.
      clientModels.get(sessionId)?.delete(surfaceId)
      ensureLog(session, surfaceId).entries.push(entry)
    } else {
      let held = heldData.get(sessionId)
      if (held === undefined) {
        held = new Map()
        heldData.set(sessionId, held)
      }
      const heldEntries = held.get(surfaceId)
      if (heldEntries === undefined) {
        held.set(surfaceId, [entry])
      } else {
        heldEntries.push(entry)
      }
    }
  }
  for (const [surfaceId, added] of appended) {
    const log = session.get(surfaceId)
    if (log === undefined) {
      continue
    }
    // An append that precedes what the frames already applied would land its older value last:
    // the slice from the append's rank up replays instead, narrowed so a retained ancestor
    // write carries only the batch's subtree, and spliced with the saved client model.
    const delivered = log.deliveredOrder
    // An append a delivered delete ended describes the generation that delete closed: it leaves the
    // delivery batch — the frames keep the replacement's values — while the ordered history keeps
    // it for a remount replay. A delete sharing the watermark's rank still counts: the delete and
    // its replacement create ride one fence, and the boundary is already delivered.
    const endedByDeliveredDelete = (order: A2uiTranscriptRank): boolean =>
      delivered !== undefined &&
      log.entries.some(
        (held) =>
          'deleteSurface' in held.message &&
          held.order !== undefined &&
          compareA2uiTranscriptRanks(held.order, order) > 0 &&
          compareA2uiTranscriptRanks(delivered, held.order) >= 0
      )
    const live = added.filter(
      (entry) =>
        entry.order === undefined ||
        delivered === undefined ||
        compareA2uiTranscriptRanks(entry.order, delivered) >= 0 ||
        !endedByDeliveredDelete(entry.order)
    )
    let aheadRank: A2uiTranscriptRank | undefined
    for (const entry of live) {
      if (
        entry.order !== undefined &&
        delivered !== undefined &&
        compareA2uiTranscriptRanks(entry.order, delivered) < 0
      ) {
        aheadRank =
          aheadRank === undefined || compareA2uiTranscriptRanks(entry.order, aheadRank) < 0
            ? entry.order
            : aheadRank
      }
    }
    if (aheadRank !== undefined) {
      const sliced = a2uiReplaySlice(log.entries, aheadRank, log.deliveredOrder, live, {
        modelPaths: (entry) => a2uiModelPaths(entry.message),
        isBoundary: (entry) => 'createSurface' in entry.message || 'deleteSurface' in entry.message,
        isCreate: (entry) => 'createSurface' in entry.message,
        valueOf: (entry) => entry.message
      })
      const narrowed = narrowAncestorReplayWrites(sliced, live, narrowAccessors)
      const replay = splicedFeed(sessionId, surfaceId, narrowed)
      for (const frame of log.frames) {
        frame.feed(replay)
      }
    } else if (live.length > 0) {
      const forwarded = live.map((held) => held.message)
      for (const frame of log.frames) {
        frame.post(a2uiToolResult(forwarded))
      }
    }
    for (const entry of log.entries) {
      if (
        entry.order !== undefined &&
        (log.deliveredOrder === undefined ||
          compareA2uiTranscriptRanks(log.deliveredOrder, entry.order) < 0)
      ) {
        log.deliveredOrder = entry.order
      }
    }
    for (const waiter of log.waiters) {
      log.waiters.delete(waiter)
      waiter.feed(splicedFeed(sessionId, surfaceId, log.entries))
    }
  }
}

export function releaseA2uiAtomSession(sessionId: string): void {
  sessions.delete(sessionId)
  heldData.delete(sessionId)
  selections.delete(sessionId)
  clientModels.delete(sessionId)
  sessionGenerations.set(sessionId, (sessionGenerations.get(sessionId) ?? 0) + 1)
  releaseA2uiConnectSession(sessionId)
}
