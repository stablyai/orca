import { describe, expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { makeTabGroup, makeUnifiedTab } from './tab-group.test-fixture'
import { recordRecentTabActivation } from './tab-selection-history'
import { buildHydratedTabState } from './tabs-hydration'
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
    state.reconcileWorktreeTabModels([WORKTREE])
    const group = store.getState().groupsByWorktree[WORKTREE]?.[0]
    expect(group?.tabOrder).toEqual(['t1', 't2'])
    expect(group?.activeTabId).toBe('t2')
  })

  it('keeps recentTabIds normalization lazy on main-owned hydration while preserving MRU on tab switch', () => {
    const session = {
      ...getDefaultWorkspaceSession(),
      unifiedTabs: {
        'wt-omitted': [
          makeUnifiedTab({ id: 't1', worktreeId: 'wt-omitted', groupId: 'g1', sortOrder: 0 }),
          makeUnifiedTab({ id: 't2', worktreeId: 'wt-omitted', groupId: 'g1', sortOrder: 1 })
        ],
        'wt-unnormalized': [
          makeUnifiedTab({ id: 't3', worktreeId: 'wt-unnormalized', groupId: 'g2', sortOrder: 0 }),
          makeUnifiedTab({ id: 't4', worktreeId: 'wt-unnormalized', groupId: 'g2', sortOrder: 1 })
        ]
      },
      tabGroups: {
        'wt-omitted': [
          { id: 'g1', worktreeId: 'wt-omitted', activeTabId: 't1', tabOrder: ['t1', 't2'] }
        ],
        'wt-unnormalized': [
          {
            id: 'g2',
            worktreeId: 'wt-unnormalized',
            activeTabId: 't3',
            tabOrder: ['t3', 't4'],
            recentTabIds: ['t3', 't4']
          }
        ]
      },
      activeGroupIdByWorktree: { 'wt-omitted': 'g1', 'wt-unnormalized': 'g2' }
    }
    const hydrated = buildHydratedTabState(session, new Set(['wt-omitted', 'wt-unnormalized']))
    const omittedGroup = hydrated.groupsByWorktree['wt-omitted']![0]!
    const unnormalizedGroup = hydrated.groupsByWorktree['wt-unnormalized']![0]!
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      expect(omittedGroup.recentTabIds).toBeUndefined()
      expect(unnormalizedGroup.recentTabIds).toEqual(['t3', 't4'])
    } else {
      expect(omittedGroup.recentTabIds).toEqual(['t1'])
      expect(unnormalizedGroup.recentTabIds).toEqual(['t4', 't3'])
    }
    expect(
      recordRecentTabActivation(
        omittedGroup.recentTabIds,
        omittedGroup.tabOrder,
        omittedGroup.activeTabId,
        't2'
      )
    ).toEqual(['t1', 't2'])
    expect(
      recordRecentTabActivation(
        unnormalizedGroup.recentTabIds,
        unnormalizedGroup.tabOrder,
        unnormalizedGroup.activeTabId,
        't4'
      )
    ).toEqual(['t3', 't4'])
  })
})
