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
// The client model a frame held when it unmounted: virtualization scrolls a surface out with its
// unsent input, and the remount's create would copy the original model over it. Saved before the
// link dies, restored on the registration feed, dropped with the delete or the session.
const clientModels = new Map<string, Map<string, unknown>>()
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

/**
 * Transcript order, then arrival order: an update recorded out of sequence replays in sequence.
 * A delete makes the stream generation-sensitive: the split that leads creates would put a
 * replacement create before the delete that ended the generation it replaces, so a log holding
 * a delete replays as one ordered stream.
 */
function feedOrder(entries: Entry[]): A2uiWireMessage[] {
  const sorted = orderedA2uiEntries(entries)
  if (sorted.some((entry) => 'deleteSurface' in entry.message)) {
    return sorted.map((entry) => entry.message)
  }
  return [
    ...sorted.filter((entry) => 'createSurface' in entry.message),
    ...sorted.filter((entry) => !('createSurface' in entry.message))
  ].map((entry) => entry.message)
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

/** The live model an unmounting frame handed over, before its generation or session goes. */
export function saveA2uiClientModel(sessionId: string, surfaceId: string, model: unknown): void {
  if (model === undefined) {
    return
  }
  let models = clientModels.get(sessionId)
  if (models === undefined) {
    models = new Map()
    clientModels.set(sessionId, models)
  }
  models.set(surfaceId, model)
}

export function readA2uiClientModel(sessionId: string, surfaceId: string): unknown {
  return clientModels.get(sessionId)?.get(surfaceId)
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
    handle.feed(feedOrder(entry.entries))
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
    // An append that precedes what the frames already applied would land its older value last —
    // An append that precedes what the frames already applied would land its older value last:
    // the slice from the append's rank up replays instead — the feed a register gets minus the
    // entries the frames already hold, so the leading create never replaces the live model.
    const delivered = log.deliveredOrder
    let aheadRank: A2uiTranscriptRank | undefined
    for (const entry of added) {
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
      const replay = a2uiReplaySlice(log.entries, aheadRank, log.deliveredOrder, added, {
        modelPaths: (entry) => a2uiModelPaths(entry.message),
        isBoundary: (entry) => 'createSurface' in entry.message || 'deleteSurface' in entry.message
      }).map((entry) => entry.message)
      for (const frame of log.frames) {
        frame.feed(replay)
      }
    } else {
      const forwarded = added.map((held) => held.message)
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
      waiter.feed(feedOrder(log.entries))
    }
  }
}

export function releaseA2uiAtomSession(sessionId: string): void {
  sessions.delete(sessionId)
  heldData.delete(sessionId)
  selections.delete(sessionId)
  clientModels.delete(sessionId)
  releaseA2uiConnectSession(sessionId)
}
