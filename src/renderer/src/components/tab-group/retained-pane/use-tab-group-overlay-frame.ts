import { useExpandedTabGroup } from '../expanded-tab-group'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  ALL_OUTER_EDGES,
  resolveTabGroupEdgesById,
  tabGroupOuterEdgeAttributes,
  tabGroupPaneFrameAttributes,
  type TabGroupOuterEdgeAttributes,
  type TabGroupPaneFrameAttributes
} from '../panel/tab-group-frame'

const EDGE_TOP = 1
const EDGE_RIGHT = 2
const EDGE_BOTTOM = 4
const EDGE_LEFT = 8
const HAS_SPLIT = 16

/** Pane-card frame and outer-edge attributes derived once from the split tree for every worktree-level overlay host. */
export function useTabGroupOverlayFrame(
  worktreeId: string,
  groupId?: string
): TabGroupPaneFrameAttributes & TabGroupOuterEdgeAttributes & { 'data-hidden-by-expansion'?: '' } {
  const expanded = useExpandedTabGroup(worktreeId)
  // Pack into a single bitmask so Zustand compares by primitive equality and skips unrelated re-renders.
  const mask = useAppStoreKey('layoutByWorktree', (layoutByWorktree) => {
    const layout = layoutByWorktree?.[worktreeId]
    const edges =
      groupId !== undefined
        ? (resolveTabGroupEdgesById(layout).get(groupId) ?? ALL_OUTER_EDGES)
        : ALL_OUTER_EDGES
    return (
      (edges.top ? EDGE_TOP : 0) |
      (edges.right ? EDGE_RIGHT : 0) |
      (edges.bottom ? EDGE_BOTTOM : 0) |
      (edges.left ? EDGE_LEFT : 0) |
      (layout?.type === 'split' ? HAS_SPLIT : 0)
    )
  })
  if (expanded) {
    return {
      ...tabGroupPaneFrameAttributes(false),
      ...tabGroupOuterEdgeAttributes(ALL_OUTER_EDGES),
      'data-hidden-by-expansion': expanded === groupId ? undefined : ''
    }
  }
  return {
    ...tabGroupPaneFrameAttributes((mask & HAS_SPLIT) !== 0),
    ...tabGroupOuterEdgeAttributes({
      top: (mask & EDGE_TOP) !== 0,
      right: (mask & EDGE_RIGHT) !== 0,
      bottom: (mask & EDGE_BOTTOM) !== 0,
      left: (mask & EDGE_LEFT) !== 0
    })
  }
}
