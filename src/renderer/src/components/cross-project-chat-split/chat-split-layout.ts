import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { buildSplitNode } from '../../../../shared/workspace-layout/tab-groups/tab-group-layout-tree'

export function chatSplitGrid(ids: readonly string[]): TabGroupLayoutNode {
  const first = ids[0]!
  const second = ids[1]!
  if (ids.length === 2) {
    return buildSplitNode(first, second, 'horizontal', 'second')
  }
  return {
    type: 'split',
    direction: 'vertical',
    ratio: 0.5,
    first: buildSplitNode(first, second, 'horizontal', 'second'),
    second:
      ids.length === 3
        ? { type: 'leaf', groupId: ids[2]! }
        : buildSplitNode(ids[2]!, ids[3]!, 'horizontal', 'second')
  }
}
