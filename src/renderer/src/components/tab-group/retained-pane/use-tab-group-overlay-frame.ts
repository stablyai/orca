import { useAppStore } from '../../../store/index'
import {
  tabGroupPaneFrameAttributes,
  type TabGroupPaneFrameAttributes
} from '../panel/tab-group-frame'

/** Pane-card frame attributes derived once from the split tree for every worktree-level overlay host. */
export function useTabGroupOverlayFrame(worktreeId: string): TabGroupPaneFrameAttributes {
  return tabGroupPaneFrameAttributes(
    useAppStore((state) => state.layoutByWorktree?.[worktreeId]?.type === 'split')
  )
}
