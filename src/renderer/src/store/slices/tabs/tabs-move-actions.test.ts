import { expect, it } from 'vitest'
import { useAppStore } from '../../index'
import { makeTabGroup, makeUnifiedTab } from './tab-group.test-fixture'

const WT = 'wt-move-focus'

// Layout g1 | (g2 / g3); g2 holds only t2, so moving t2 out empties g2, whose layout sibling is g3.
it.each([
  {
    case: 'background move keeps an untouched active group',
    active: 'g1',
    target: 'g3',
    activate: false,
    expected: 'g1'
  },
  {
    case: 'activating move focuses a target that is not the sibling',
    active: 'g2',
    target: 'g1',
    activate: true,
    expected: 'g1'
  },
  {
    case: 'background move out of the active group focuses its sibling',
    active: 'g2',
    target: 'g1',
    activate: false,
    expected: 'g3'
  }
])('moveUnifiedTabToGroup emptying its source: $case', ({ active, target, activate, expected }) => {
  useAppStore.setState({
    activeWorktreeId: WT,
    unifiedTabsByWorktree: {
      [WT]: ['1', '2', '3'].map((n) =>
        makeUnifiedTab({ id: `t${n}`, worktreeId: WT, groupId: `g${n}` })
      )
    },
    groupsByWorktree: {
      [WT]: ['1', '2', '3'].map((n) =>
        makeTabGroup({ id: `g${n}`, worktreeId: WT, tabOrder: [`t${n}`], activeTabId: `t${n}` })
      )
    },
    layoutByWorktree: {
      [WT]: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', groupId: 'g1' },
        second: {
          type: 'split',
          direction: 'vertical',
          first: { type: 'leaf', groupId: 'g2' },
          second: { type: 'leaf', groupId: 'g3' }
        }
      }
    },
    activeGroupIdByWorktree: { [WT]: active }
  })

  expect(useAppStore.getState().moveUnifiedTabToGroup('t2', target, { activate })).toBe(true)

  const state = useAppStore.getState()
  expect(state.groupsByWorktree[WT].map((group) => group.id)).toEqual(['g1', 'g3'])
  expect(state.unifiedTabsByWorktree[WT].find((tab) => tab.id === 't2')?.groupId).toBe(target)
  expect(state.activeGroupIdByWorktree[WT]).toBe(expected)
})
