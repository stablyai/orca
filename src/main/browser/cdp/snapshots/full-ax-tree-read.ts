import { isPlainRecord } from '../../../../shared/validation/plain-record'

type SendCdp = (method: string, params: Record<string, unknown>) => Promise<unknown>
type AxNode = Record<string, unknown> & { nodeId: string }

const CONCURRENT_READS = 16

function isAxNode(value: unknown): value is AxNode {
  return isPlainRecord(value) && typeof value.nodeId === 'string'
}

function childIdsOf(node: AxNode): string[] {
  return Array.isArray(node.childIds)
    ? node.childIds.filter((id): id is string => typeof id === 'string')
    : []
}

/** The tree in getFullAXTree's own breadth-first order, or null when the page changed under the walk. */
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

async function walkAxTree(
  send: SendCdp,
  frame: Record<string, unknown>,
  isCancelled: () => boolean
): Promise<AxNode[] | null> {
  const first = await send('Accessibility.getRootAXNode', frame)
  const root = isPlainRecord(first) ? first.node : null
  if (!isAxNode(root)) {
    return null
  }
  const nodes = new Map([[root.nodeId, root]])
  const parents = [root]
  const readChildren = async (parent: AxNode): Promise<void> => {
    if (childIdsOf(parent).every((id) => nodes.has(id))) {
      return
    }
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
  while (next < parents.length && !isCancelled()) {
    const batch = parents.slice(next, next + CONCURRENT_READS)
    next += batch.length
    await Promise.all(batch.map(readChildren))
  }
  return isCancelled() ? null : inTreeOrder(root, nodes)
}

/**
 * Answers Accessibility.getFullAXTree from many small replies. Electron decodes each reply on the main
 * thread, so a large page's whole tree in one reply froze every window for up to seconds.
 */
export async function readFullAxTree(
  send: SendCdp,
  params: Record<string, unknown>,
  isCancelled: () => boolean
): Promise<unknown> {
  const { frameId, ...rest } = params
  if (Object.keys(rest).length === 0) {
    const frame = typeof frameId === 'string' ? { frameId } : {}
    const nodes = await walkAxTree(send, frame, isCancelled).catch(() => null)
    if (nodes) {
      return { nodes }
    }
  }
  // The page changed mid-walk, or accessibility is off for this client.
  return isCancelled() ? { nodes: [] } : send('Accessibility.getFullAXTree', params)
}
