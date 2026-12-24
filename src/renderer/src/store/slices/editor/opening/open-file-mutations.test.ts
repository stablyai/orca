import { expect, it } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { createTestStore } from '../../../testing/app-store-test-fixture'
import { makeTabGroup, makeUnifiedTab } from '../../tabs/tab-group.test-fixture'
import { makeOpenFile } from '../types/open-file.test-fixture'

const WORKTREE = FLOATING_TERMINAL_WORKTREE_ID
const FILE = 'app.ts'

it('setActiveFile keeps the active tab when an earlier tab in its group shows the same file', () => {
  const store = createTestStore()
  const tab = (id: string) =>
    makeUnifiedTab({
      id,
      worktreeId: WORKTREE,
      groupId: 'g1',
      contentType: 'diff',
      entityId: FILE
    })
  store.setState({
    openFiles: [makeOpenFile({ id: FILE, worktreeId: WORKTREE })],
    unifiedTabsByWorktree: { [WORKTREE]: [tab('first'), tab('second')] },
    groupsByWorktree: {
      [WORKTREE]: [
        makeTabGroup({
          id: 'g1',
          worktreeId: WORKTREE,
          tabOrder: ['first', 'second'],
          activeTabId: 'second'
        })
      ]
    },
    activeGroupIdByWorktree: { [WORKTREE]: 'g1' }
  })
  store.getState().setActiveFile(FILE, WORKTREE)
  expect(store.getState().groupsByWorktree[WORKTREE]?.[0]?.activeTabId).toBe('second')
})
