import { describe, expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { makeTabGroup, makeUnifiedTab } from './tab-group.test-fixture'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { makeTab } from '../../terminals/testing/terminal-tab.test-fixture'

const WORKTREE = FLOATING_TERMINAL_WORKTREE_ID
const GROUP = 'g1'

function tab(id: string, contentType: Tab['contentType'], sortOrder: number): Tab {
  return makeUnifiedTab({
    id,
    worktreeId: WORKTREE,
    groupId: GROUP,
    contentType,
    sortOrder,
    createdAt: sortOrder
  })
}

describe('startup restore of a pane whose active tab was a diff', () => {
  it('shows the terminal used last and not the first one after hydration and reconcile', () => {
    const store = createTestStore()
    const session = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {
        [WORKTREE]: [
          makeTab({ id: 't1', worktreeId: WORKTREE, sortOrder: 1, createdAt: 1 }),
          makeTab({ id: 't2', worktreeId: WORKTREE, sortOrder: 2, createdAt: 2 })
        ]
      },
      unifiedTabs: {
        [WORKTREE]: [tab('t1', 'terminal', 1), tab('t2', 'terminal', 2), tab('d1', 'diff', 3)]
      },
      tabGroups: {
        [WORKTREE]: [
          makeTabGroup({
            id: GROUP,
            worktreeId: WORKTREE,
            tabOrder: ['t1', 't2', 'd1'],
            activeTabId: 'd1',
            recentTabIds: ['t2', 'd1']
          })
        ]
      },
      activeGroupIdByWorktree: { [WORKTREE]: GROUP }
    }
    const state = store.getState()
    state.hydrateWorkspaceSession(session)
    state.hydrateTabsSession(session)
    const group = store.getState().groupsByWorktree[WORKTREE]?.[0]
    expect(group?.tabOrder).toEqual(['t1', 't2'])
    expect(group?.activeTabId).toBe('t2')
  })
})

describe('restore of a window that shares a workspace', () => {
  it("keeps its saved split in front although main's first frame brings the splits", () => {
    const store = createTestStore()
    store.getState().hydrateTabsSession({
      ...getDefaultWorkspaceSession(),
      unifiedTabs: {},
      tabGroups: {},
      activeGroupIdByWorktree: { [WORKTREE]: 'g2' }
    })
    expect(store.getState().activeGroupIdByWorktree[WORKTREE]).toBe('g2')
  })
})
