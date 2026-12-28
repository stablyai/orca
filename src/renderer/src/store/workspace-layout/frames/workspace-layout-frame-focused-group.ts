import { findClosedGroupSuccessorId } from '../../../../../shared/workspace-layout/tab-groups/tab-group-layout-tree'
import type { LayoutFrameSlices } from './workspace-layout-frame-slices'
import type { LayoutFrameStoreState } from './workspace-layout-frame-store-patch'

/** The frame's focused group; one main closed hands focus to its neighbour, as a close here does. */
export function frameFocusedGroupId(
  state: Pick<LayoutFrameStoreState, 'activeGroupIdByWorktree' | 'layoutByWorktree'>,
  built: Pick<LayoutFrameSlices, 'activeGroupIdByWorktree' | 'groupsByWorktree'>,
  key: string
): string | undefined {
  const framed = built.activeGroupIdByWorktree[key]
  const focused = state.activeGroupIdByWorktree[key]
  const layout = state.layoutByWorktree[key]
  const shown = (id: string): boolean =>
    built.groupsByWorktree[key]?.some((group) => group.id === id) ?? false
  if (!focused || !layout || shown(focused)) {
    return framed
  }
  const successor = findClosedGroupSuccessorId(layout, focused)
  return successor && shown(successor) ? successor : framed
}
