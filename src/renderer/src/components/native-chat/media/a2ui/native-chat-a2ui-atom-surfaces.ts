// One wire-message log per atoms surface, per session: a surface outlives the fence that created
// it, and a virtualized transcript can mount an update fence while the create fence stays out of
// view. The frame reads its log when it registers; every later append is forwarded to the live
// frames as the tool-result notification the bundle's view protocol paints from.
import type { A2uiWireMessage } from '../../../../../../shared/native-chat/a2ui/native-chat-a2ui-schemas'
import { messageHasA2uiExtensionComponent } from '../../../../../../shared/native-chat/a2ui/native-chat-a2ui-atoms'
import { targetSurfaceId } from './native-chat-a2ui-processor-registry'

export type A2uiAtomFrameHandle = {
  /** The frame's own feed: its host's setToolCall, which paints once the document initialized. */
  feed: (messages: readonly A2uiWireMessage[]) => void
  /** The frame's raw link post: a tool-result the running document is ready to paint. */
  post: (message: unknown) => void
}

type SurfaceLog = {
  messages: A2uiWireMessage[]
  frames: Set<A2uiAtomFrameHandle>
  /** Frames that registered against an empty log; the next append feeds them. */
  waiters: Set<A2uiAtomFrameHandle>
}

const sessions = new Map<string, Map<string, SurfaceLog>>()

function toolResult(messages: readonly A2uiWireMessage[]): unknown {
  return {
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: { structuredContent: { messages } }
  }
}

/**
 * Creates lead: an update recorded before its create fence mounted must not head the feed —
 * the decoder ignores an update for a surface it has never seen, and drops it for good.
 */
function sorted(messages: readonly A2uiWireMessage[]): A2uiWireMessage[] {
  return [
    ...messages.filter((message) => 'createSurface' in message),
    ...messages.filter((message) => !('createSurface' in message))
  ]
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
  let session = sessions.get(sessionId)
  if (session === undefined) {
    session = new Map()
    sessions.set(sessionId, session)
  }
  let log = session.get(surfaceId)
  if (log === undefined) {
    log = { messages: [], frames: new Set(), waiters: new Set() }
    session.set(surfaceId, log)
  }
  const entry = log
  entry.frames.add(handle)
  if (entry.messages.length > 0) {
    handle.feed(sorted(entry.messages))
    return () => entry.frames.delete(handle)
  }
  entry.waiters.add(handle)
  return () => {
    entry.frames.delete(handle)
    entry.waiters.delete(handle)
  }
}

/**
 * Record one fence's messages for the atoms surfaces they belong to: a create whose fence names
 * it as extension, an update for a surface already logged, or an update carrying atoms components
 * for a surface this session never saw created. Each append goes to the surface's live frames and
 * feeds its waiting ones.
 */
export function recordA2uiAtomFence(
  sessionId: string,
  messages: readonly A2uiWireMessage[],
  extensionSurfaceIds: ReadonlySet<string>
): void {
  let session = sessions.get(sessionId)
  if (session === undefined) {
    session = new Map()
    sessions.set(sessionId, session)
  }
  const appended = new Map<string, A2uiWireMessage[]>()
  for (const message of messages) {
    const surfaceId = targetSurfaceId(message)
    if (surfaceId === undefined) {
      continue
    }
    const relevant =
      'createSurface' in message
        ? extensionSurfaceIds.has(surfaceId)
        : session.has(surfaceId) || messageHasA2uiExtensionComponent(message)
    if (!relevant) {
      continue
    }
    let log = session.get(surfaceId)
    if (log === undefined) {
      log = { messages: [], frames: new Set(), waiters: new Set() }
      session.set(surfaceId, log)
    }
    log.messages.push(message)
    const queue = appended.get(surfaceId)
    if (queue === undefined) {
      appended.set(surfaceId, [message])
    } else {
      queue.push(message)
    }
  }
  for (const [surfaceId, added] of appended) {
    const log = session.get(surfaceId)
    if (log === undefined) {
      continue
    }
    for (const frame of log.frames) {
      frame.post(toolResult(added))
    }
    for (const waiter of log.waiters) {
      log.waiters.delete(waiter)
      waiter.feed(sorted(log.messages))
    }
  }
}

export function releaseA2uiAtomSession(sessionId: string): void {
  sessions.delete(sessionId)
}
