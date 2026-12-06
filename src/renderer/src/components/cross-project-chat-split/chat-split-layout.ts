import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'

function splitRows(
  nodes: readonly TabGroupLayoutNode[],
  direction: 'horizontal' | 'vertical'
): TabGroupLayoutNode {
  if (nodes.length === 1) {
    return nodes[0]!
  }
  const middle = Math.ceil(nodes.length / 2)
  return {
    type: 'split',
    direction,
    ratio: middle / nodes.length,
    first: splitRows(nodes.slice(0, middle), direction),
    second: splitRows(nodes.slice(middle), direction)
  }
}

export function chatSplitGrid(ids: readonly string[]): TabGroupLayoutNode {
  const rowCount = Math.ceil(ids.length / Math.ceil(Math.sqrt(ids.length)))
  const rows: TabGroupLayoutNode[] = []
  let offset = 0
  for (let row = 0; row < rowCount; row++) {
    const size = Math.ceil((ids.length - offset) / (rowCount - row))
    rows.push(
      splitRows(
        ids.slice(offset, offset + size).map((groupId) => ({ type: 'leaf', groupId })),
        'horizontal'
      )
    )
    offset += size
  }
  return splitRows(rows, 'vertical')
}
