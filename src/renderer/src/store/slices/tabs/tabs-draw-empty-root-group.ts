import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { replaceRecordEntries } from '../../record-transitions/keyed-record-transitions'
import { emptySplitGroup } from './tabs-group-actions'
import type { TabsSlice, TabsSliceGet, TabsSliceSet } from './tabs-slice-contract'

export function createDrawEmptyRootGroupAction(
  set: TabsSliceSet,
  get: TabsSliceGet
): Pick<TabsSlice, 'drawEmptyRootGroup'> {
  return {
    drawEmptyRootGroup: (worktreeId) => {
      const existing = get().groupsByWorktree[worktreeId] ?? []
      if (existing.length > 0) {
        return get().activeGroupIdByWorktree[worktreeId] ?? existing[0].id
      }
      // Fresh, not the workspace's root id: that group may be one a tab window holds, and main
      // refuses opens naming a hidden group but makes an unknown one a new group of this window.
      const groupId = createBrowserUuid()
      set((state) => ({
        groupsByWorktree: replaceRecordEntries(state.groupsByWorktree, [
          [worktreeId, [emptySplitGroup(worktreeId, groupId)]]
        ]),
        layoutByWorktree: replaceRecordEntries<TabGroupLayoutNode>(state.layoutByWorktree, [
          [worktreeId, { type: 'leaf', groupId }]
        ]),
        activeGroupIdByWorktree: replaceRecordEntries(state.activeGroupIdByWorktree, [
          [worktreeId, groupId]
        ])
      }))
      return groupId
    }
  }
}
