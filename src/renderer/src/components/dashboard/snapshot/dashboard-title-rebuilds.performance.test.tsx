// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { buildDashboardSnapshot } from './build-dashboard-snapshot'
import { createDashboardSnapshotReuse } from './dashboard-snapshot-reuse'
import { useLiveDashboardSnapshot } from './useLiveDashboardSnapshot'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'

const LEAF_1 = '00000000-0000-4000-8000-000000000001'
const LEAF_2 = '00000000-0000-4000-8000-000000000002'
const WORKTREE_ID = 'repo::/repo/wt'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function terminalTab(id: string, title: string): TerminalTab {
  return {
    id,
    ptyId: null,
    worktreeId: WORKTREE_ID,
    title,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

// Guards #80739: every tab title or label change rebuilt every workspace and card of the open board.
it('rebuilds the board only for a tab title one of its cards shows', () => {
  useAppStore.setState({
    repos: [{ id: 'repo', path: '/repo', displayName: 'Repo', badgeColor: '#000', addedAt: 1 }],
    worktreesByRepo: {
      repo: [makeWorktree({ id: WORKTREE_ID, repoId: 'repo', path: '/repo/wt' })]
    },
    tabsByWorktree: {
      [WORKTREE_ID]: [
        terminalTab('plain', 'server one'),
        terminalTab('single', '✳ Fix login'),
        terminalTab('split', '✳ First')
      ]
    },
    terminalLayoutsByTabId: {
      split: {
        root: {
          type: 'split',
          direction: 'horizontal',
          first: { type: 'leaf', leafId: LEAF_1 },
          second: { type: 'leaf', leafId: LEAF_2 }
        },
        activeLeafId: LEAF_1,
        expandedLeafId: null
      }
    },
    runtimePaneTitlesByTabId: { split: { 1: '✳ First', 2: '✳ Second' } }
  })
  for (const paneKey of [`single:${LEAF_1}`, `split:${LEAF_1}`, `split:${LEAF_2}`]) {
    useAppStore
      .getState()
      .setAgentStatus(paneKey, { state: 'done', prompt: '', agentType: 'claude' })
  }
  const names = (cards: { paneKey: string; conversationName?: string }[]) =>
    Object.fromEntries(cards.map((card) => [card.paneKey, card.conversationName]))
  // The pop-out publishes from its own reuse, without this hook.
  const popoutReuse = createDashboardSnapshotReuse()
  const popoutNames = () =>
    names(
      buildDashboardSnapshot(
        {
          ...useAppStore.getState(),
          runtimeStatusByEnvironmentId: new Map(),
          chatNames: new Map()
        },
        1,
        { reuse: popoutReuse }
      ).cards
    )
  const { result } = renderHook(() => useLiveDashboardSnapshot())
  const before = {
    [`single:${LEAF_1}`]: 'Fix login',
    [`split:${LEAF_1}`]: 'First',
    [`split:${LEAF_2}`]: 'Second'
  }
  expect(names(result.current.cards)).toEqual(before)
  expect(popoutNames()).toEqual(before)

  const initial = result.current
  act(() => useAppStore.getState().updateTabTitle('plain', 'server two'))
  act(() => useAppStore.getState().updateTabTitle('split', '✳ Second'))
  expect(result.current).toBe(initial)

  act(() => useAppStore.getState().updateTabTitle('single', '✳ Fix logout'))
  const after = { ...before, [`single:${LEAF_1}`]: 'Fix logout' }
  expect(names(result.current.cards)).toEqual(after)
  expect(popoutNames()).toEqual(after)
})
