import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '../../../store/index'
import {
  resolveTabGroupEdgeTouch,
  tabGroupPaneFrameAttributes,
  type TabGroupPaneFrameAttributes
} from '../panel/tab-group-frame'

/** Pane-card frame attributes derived once from the split tree for every worktree-level overlay host. */
export function useTabGroupOverlayFrame(
  worktreeId: string,
  groupId: string | undefined
): TabGroupPaneFrameAttributes {
  return useAppStore(
    useShallow((state) => {
      const layout = state.layoutByWorktree?.[worktreeId]
      return tabGroupPaneFrameAttributes(
        resolveTabGroupEdgeTouch(layout, groupId),
        layout?.type === 'split'
      )
    })
  )
}
