import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '../../../store/index'
import {
  hasTabGroupSplitSeam,
  resolveTabGroupEdgeTouch,
  seamCornersFromEdges,
  shouldShowPaneCardBorder,
  tabGroupOverlaySeamCornerClasses
} from '../panel/tab-group-frame'

export type TabGroupOverlayFrame = {
  /** Bottom-corner radius classes matching the owning group's inner-seam edges, or '' when square. */
  overlayCornerClass: string
  /** True when the workspace has a single group, so single-pane cards hide their focus border. */
  hideSinglePaneBorder: boolean
}

/** Shared overlay frame state derived once from the split tree for every worktree-level overlay host. */
export function useTabGroupOverlayFrame(
  worktreeId: string,
  groupId: string | undefined
): TabGroupOverlayFrame {
  return useAppStore(
    useShallow((state) => {
      const layout = state.layoutByWorktree[worktreeId]
      const hasSplitGroups = layout?.type === 'split'
      const hasSeam = hasTabGroupSplitSeam(worktreeId, hasSplitGroups)
      const edges = hasSeam && groupId ? resolveTabGroupEdgeTouch(layout, groupId) : null
      return {
        overlayCornerClass: edges
          ? tabGroupOverlaySeamCornerClasses(seamCornersFromEdges(edges))
          : '',
        hideSinglePaneBorder: !shouldShowPaneCardBorder({
          hasSplitGroups,
          hasMultiplePanes: false
        })
      }
    })
  )
}
