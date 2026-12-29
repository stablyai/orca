import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TabsSlice } from './tabs-slice-contract'
import { updateSplitRatio } from '../../../../../shared/workspace-layout/tab-groups/tab-group-layout-tree'
import { replaceRecordEntries } from '../../record-transitions/keyed-record-transitions'
import type { AppStoreSet } from '../../types'

export function createTabsSplitRatioActions(
  set: AppStoreSet
): Pick<TabsSlice, 'setTabGroupSplitRatio'> {
  return {
    setTabGroupSplitRatio: (worktreeId, nodePath, ratio) => {
      set((state) => {
        const currentLayout = state.layoutByWorktree[worktreeId]
        if (!currentLayout) {
          return state
        }
        // No-op ratios must preserve root identity to avoid waking every subscriber (STA-3328).
        let targetNode: TabGroupLayoutNode | undefined = currentLayout
        for (const segment of nodePath.length > 0 ? nodePath.split('.') : []) {
          targetNode =
            targetNode &&
            targetNode.type === 'split' &&
            (segment === 'first' || segment === 'second')
              ? targetNode[segment]
              : undefined
        }
        if (!targetNode || targetNode.type !== 'split' || (targetNode.ratio ?? 0.5) === ratio) {
          return state
        }
        return {
          // Why: split ratios belong to the tab-group model (not transient UI), so persist them for restores and multi-step group ops.
          layoutByWorktree: replaceRecordEntries(state.layoutByWorktree, [
            [
              worktreeId,
              updateSplitRatio(currentLayout, nodePath.length > 0 ? nodePath.split('.') : [], ratio)
            ]
          ])
        }
      })
    }
  }
}
