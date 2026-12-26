import { isPlainRecord } from '../../../../shared/validation/plain-record'
import {
  assertRemoteCliPageAccess,
  readRemoteCliAdmittedPage
} from '../../routing/input-ownership/remote-cli-page-admission'

type SendCdp = (method: string, params: Record<string, unknown>) => Promise<unknown>
type DebuggerListener = (event: unknown, method: string, params: unknown, from?: string) => void
/** The parts of a page's WebContents this read uses. */
export type AxTreePage = {
  id: number
  isDestroyed: () => boolean
  debugger: {
    isAttached: () => boolean
    sendCommand: (
      method: string,
      params: Record<string, unknown>,
      sessionId?: string
    ) => Promise<unknown>
    on: (event: 'message', listener: DebuggerListener) => unknown
    removeListener: (event: 'message', listener: DebuggerListener) => unknown
  }
}
type AxNode = Record<string, unknown> & { nodeId: string }

const CONCURRENT_READS = 64
/** A page that changes nonstop never finishes in pieces, so read it whole for a while. */
const CHANGED_READS_BEFORE_PAUSE = 2
const PAUSE_MS = 5_000
const changedReads = new WeakMap<AxTreePage, { count: number; at: number }>()
type PieceRead = {
  sessionId?: string
  interrupted: boolean
  turnedOff: boolean
  /** Set while this read has asked for change events it must still end. */
  endEvents: (() => Promise<unknown>) | null
  /** The events now belong to a client that watches nodes itself. */
  handedOver: boolean
}
/** One per page: ending a read stops the change events another would rely on. */
const pieceReads = new WeakMap<AxTreePage, PieceRead>()
/** Reading a node this way also subscribes the caller to its changes. */
const WATCHING_READS = new Set([
  'Accessibility.getRootAXNode',
  'Accessibility.getChildAXNodes',
  'Accessibility.getAXNodeAndAncestors'
])
/** Sessions whose client watches nodes: a read in pieces would end or hide its change events. */
const clientWatches = new WeakMap<AxTreePage, Set<string>>()

/** True for change events only Orca's own read asked for: they bypass password masking. */
export function isPieceReadEvent(page: AxTreePage, method: string, sessionId?: string): boolean {
  const read = pieceReads.get(page)
  return (
    method === 'Accessibility.nodesUpdated' &&
    !!read &&
    read.sessionId === sessionId &&
    !read.handedOver
  )
}

/** Call before forwarding a client's command: what it turns off or watches must stand. */
export function noteClientAccessibility(
  page: AxTreePage,
  method: string,
  sessionId?: string
): void {
  const current = pieceReads.get(page)
  const read = current?.sessionId === sessionId ? current : undefined
  const turnsOff = method === 'Accessibility.disable'
  if (turnsOff) {
    clientWatches.get(page)?.delete(sessionId ?? '')
  }
  if (read && (turnsOff || method === 'Accessibility.enable')) {
    read.interrupted = true
    read.turnedOff = turnsOff
  }
  if (WATCHING_READS.has(method)) {
    const watched = clientWatches.get(page) ?? new Set()
    clientWatches.set(page, watched.add(sessionId ?? ''))
    if (read) {
      read.interrupted = true
      // Chromium runs commands in order, so this ends only events asked for before the client's.
      void read.endEvents?.().then(() => (read.handedOver = true))
    }
  }
}

function recentChangedReads(page: AxTreePage): number {
  const seen = changedReads.get(page)
  return seen && Date.now() - seen.at < PAUSE_MS ? seen.count : 0
}

function isAxNode(value: unknown): value is AxNode {
  return isPlainRecord(value) && typeof value.nodeId === 'string'
}

function childIdsOf(node: AxNode): string[] {
  return Array.isArray(node.childIds)
    ? node.childIds.filter((id): id is string => typeof id === 'string')
    : []
}

/** The tree in getFullAXTree's own breadth-first order, or null when a child is missing. */
function inTreeOrder(root: AxNode, nodes: ReadonlyMap<string, AxNode>): AxNode[] | null {
  const ordered = [root]
  for (const node of ordered) {
    for (const id of childIdsOf(node)) {
      const child = nodes.get(id)
      if (!child || ordered.length > nodes.size) {
        return null
      }
      ordered.push(child)
    }
  }
  return ordered
}

async function readRoot(send: SendCdp, frame: Record<string, unknown>): Promise<AxNode | null> {
  const reply = await send('Accessibility.getRootAXNode', frame)
  return isPlainRecord(reply) && isAxNode(reply.node) ? reply.node : null
}

/** Null when the read must stop: the page changed, or nobody waits for the answer. */
async function walkAxTree(
  send: SendCdp,
  frame: Record<string, unknown>,
  root: AxNode,
  mustStop: () => boolean
): Promise<AxNode[] | null> {
  const nodes = new Map([[root.nodeId, root]])
  const parents = [root]
  const readChildren = async (parent: AxNode): Promise<void> => {
    if (childIdsOf(parent).every((id) => nodes.has(id))) {
      return
    }
    // Only nodes read this way send change events; queryAXTree's larger pieces do not.
    const reply = await send('Accessibility.getChildAXNodes', { id: parent.nodeId, ...frame })
    for (const child of isPlainRecord(reply) && Array.isArray(reply.nodes) ? reply.nodes : []) {
      if (isAxNode(child) && !nodes.has(child.nodeId)) {
        nodes.set(child.nodeId, child)
        if (childIdsOf(child).length > 0) {
          parents.push(child)
        }
      }
    }
  }
  let next = 0
  while (next < parents.length && !mustStop()) {
    const batch = parents.slice(next, next + CONCURRENT_READS)
    next += batch.length
    await Promise.all(batch.map(readChildren))
  }
  if (mustStop()) {
    return null
  }
  // Events for changes made during the walk arrive before this reply; a new document has a new root.
  const last = await readRoot(send, frame)
  return mustStop() || last?.nodeId !== root.nodeId ? null : inTreeOrder(root, nodes)
}

async function readInPieces(
  page: AxTreePage,
  send: SendCdp,
  frame: Record<string, unknown>,
  sessionId: string | undefined,
  isCancelled: () => boolean
): Promise<AxNode[] | null> {
  const { debugger: dbg } = page
  let changed = false
  const read: PieceRead = {
    sessionId,
    interrupted: false,
    turnedOff: false,
    endEvents: null,
    handedOver: false
  }
  // Otherwise every node read keeps sending events, and a large later change stalls main.
  // Sent directly: it reads nothing, and must run after access is revoked too.
  const endEvents = async (): Promise<void> => {
    read.endEvents = null
    if (!read.turnedOff && !page.isDestroyed() && dbg.isAttached()) {
      const reset = ['Accessibility.disable', 'Accessibility.enable']
      await Promise.allSettled(reset.map((method) => dbg.sendCommand(method, {}, sessionId)))
    }
  }
  const onMessage: DebuggerListener = (_event, method, _params, from) => {
    changed ||= isPieceReadEvent(page, method, from || undefined)
  }
  pieceReads.set(page, read)
  dbg.on('message', onMessage)
  try {
    // Fails when accessibility is off for this client, which must then stay off.
    const root = await readRoot(send, frame)
    if (!root) {
      return null
    }
    if (read.interrupted) {
      return null
    }
    read.endEvents = endEvents
    try {
      return await walkAxTree(send, frame, root, () => changed || read.interrupted || isCancelled())
    } finally {
      await read.endEvents?.()
    }
  } finally {
    if (changed) {
      changedReads.set(page, { count: recentChangedReads(page) + 1, at: Date.now() })
    }
    dbg.removeListener('message', onMessage)
    pieceReads.delete(page)
  }
}

/**
 * Answers Accessibility.getFullAXTree from many small replies. Electron decodes each reply on the main
 * thread, so a large page's whole tree in one reply froze every window for up to seconds. A page that
 * changes meanwhile is read whole instead, so the answer never mixes two moments.
 */
export async function readFullAxTree(
  page: AxTreePage,
  params: Record<string, unknown>,
  sessionId: string | undefined,
  isCancelled: () => boolean
): Promise<unknown> {
  const send: SendCdp = (method, stepParams) =>
    readRemoteCliAdmittedPage(page.id, () =>
      page.debugger.sendCommand(method, stepParams, sessionId)
    )
  const { frameId, ...rest } = params
  if (
    Object.keys(rest).length === 0 &&
    // Chromium itself must refuse a malformed frame.
    (frameId === undefined || typeof frameId === 'string') &&
    !pieceReads.has(page) &&
    !clientWatches.get(page)?.has(sessionId ?? '') &&
    recentChangedReads(page) < CHANGED_READS_BEFORE_PAUSE
  ) {
    const frame = frameId === undefined ? {} : { frameId }
    const nodes = await readInPieces(page, send, frame, sessionId, isCancelled).catch(() => null)
    if (nodes) {
      // The clean-up waited after the last checked step.
      assertRemoteCliPageAccess(page.id)
      return { nodes }
    }
  }
  return isCancelled() ? { nodes: [] } : send('Accessibility.getFullAXTree', params)
}
