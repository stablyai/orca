import { expect, it } from 'vitest'
import { useAppStore } from '../../index'
import { workspaceRootGroupId } from '../../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'

const WT = 'repo::/wt-all-tabs-elsewhere'

// Every group of the workspace is in tab windows, so this window holds none of them.
it('draws one empty group under a fresh id, never the root id a tab window may hold', () => {
  useAppStore.setState({
    unifiedTabsByWorktree: { [WT]: [] },
    groupsByWorktree: { [WT]: [] },
    layoutByWorktree: {},
    activeGroupIdByWorktree: {}
  })

  const drawn = useAppStore.getState().ensureWorktreeRootGroup(WT, undefined, { freshId: true })
  const state = useAppStore.getState()
  expect(drawn).not.toBe(workspaceRootGroupId(WT))
  expect(state.groupsByWorktree[WT]).toEqual([
    { id: drawn, worktreeId: WT, activeTabId: null, tabOrder: [] }
  ])
  expect(state.layoutByWorktree[WT]).toEqual({ type: 'leaf', groupId: drawn })
  expect(state.activeGroupIdByWorktree[WT]).toBe(drawn)

  // Drawing again while it is there keeps the one group.
  expect(useAppStore.getState().ensureWorktreeRootGroup(WT, undefined, { freshId: true })).toBe(
    drawn
  )
  expect(useAppStore.getState().groupsByWorktree[WT]).toHaveLength(1)
})
