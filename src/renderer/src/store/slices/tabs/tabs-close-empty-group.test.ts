import { expect, it } from 'vitest'
import { useAppStore } from '../../index'
import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { makeTabGroup, makeUnifiedTab } from './tab-group.test-fixture'

const WT = 'wt-close-empty-group'

// Invariant: a group closes iff no live tab names it in groupId; its tabOrder may have drifted.
it.each([
  { case: 'lists only a sibling-owned tab', ownsTab: false, tabOrder: ['sibling', 'ghost'] },
  { case: 'owns a listed tab', ownsTab: true, tabOrder: ['sibling', 'own'] },
  { case: 'owns a tab its tabOrder lost', ownsTab: true, tabOrder: [] }
])('closeEmptyGroup when the group $case', ({ ownsTab, tabOrder }) => {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      [WT]: [
        makeUnifiedTab({ id: 'sibling', worktreeId: WT, groupId: 'right' }),
        ...(ownsTab ? [makeUnifiedTab({ id: 'own', worktreeId: WT, groupId: 'left' })] : [])
      ]
    },
    groupsByWorktree: {
      [WT]: [
        makeTabGroup({ id: 'left', worktreeId: WT, tabOrder }),
        makeTabGroup({ id: 'right', worktreeId: WT, tabOrder: ['sibling'], activeTabId: 'sibling' })
      ]
    },
    layoutByWorktree: {
      [WT]: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', groupId: 'left' },
        second: { type: 'leaf', groupId: 'right' }
      }
    },
    activeGroupIdByWorktree: { [WT]: 'left' }
  })

  expect(useAppStore.getState().closeEmptyGroup(WT, 'left')).toBe(!ownsTab)
  const state = useAppStore.getState()
  expect(state.groupsByWorktree[WT].map((group) => group.id)).toEqual(
    ownsTab ? ['left', 'right'] : ['right']
  )
  if (!ownsTab) {
    expect(state.layoutByWorktree[WT]).toEqual({ type: 'leaf', groupId: 'right' })
    expect(state.unifiedTabsByWorktree[WT].map((tab) => tab.groupId)).toEqual(['right'])
  }
})

// Invariant: closing a group moves focus only when that group was the focused one.
const nestedLayout: TabGroupLayoutNode = {
  type: 'split',
  direction: 'horizontal',
  first: { type: 'leaf', groupId: 'B' },
  second: {
    type: 'split',
    direction: 'vertical',
    first: { type: 'leaf', groupId: 'A' },
    second: { type: 'leaf', groupId: 'C' }
  }
}

function seedGroups(
  groupIds: string[],
  layout: TabGroupLayoutNode,
  active: string,
  emptyGroup: string
): void {
  const tabFor = (groupId: string) => `tab-${groupId}`
  useAppStore.setState({
    unifiedTabsByWorktree: {
      [WT]: groupIds
        .filter((id) => id !== emptyGroup)
        .map((id) =>
          makeUnifiedTab({ id: tabFor(id), worktreeId: WT, groupId: id, contentType: 'editor' })
        )
    },
    groupsByWorktree: {
      [WT]: groupIds.map((id) =>
        id === emptyGroup
          ? makeTabGroup({ id, worktreeId: WT })
          : makeTabGroup({
              id,
              worktreeId: WT,
              tabOrder: [tabFor(id)],
              activeTabId: tabFor(id)
            })
      )
    },
    layoutByWorktree: { [WT]: layout },
    activeGroupIdByWorktree: { [WT]: active }
  })
}

it.each([
  { case: 'a non-active pane', active: 'C', closed: 'B', expected: 'C' },
  { case: 'the active pane', active: 'B', closed: 'B', expected: 'A' },
  { case: 'a non-active pane beside the active one', active: 'A', closed: 'C', expected: 'A' }
])('closeEmptyGroup of $case keeps focus unless it was focused', ({ active, closed, expected }) => {
  seedGroups(['A', 'B', 'C'], nestedLayout, active, closed)

  expect(useAppStore.getState().closeEmptyGroup(WT, closed)).toBe(true)
  expect(useAppStore.getState().activeGroupIdByWorktree[WT]).toBe(expected)
})

it('closeEmptyGroup in a two-pane split hands focus to the remaining pane', () => {
  seedGroups(
    ['left', 'right'],
    {
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'left' },
      second: { type: 'leaf', groupId: 'right' }
    },
    'left',
    'left'
  )

  useAppStore.getState().closeEmptyGroup(WT, 'left')
  expect(useAppStore.getState().activeGroupIdByWorktree[WT]).toBe('right')
})

it.each([
  { case: 'a non-active pane', active: 'C', closed: 'B', expected: 'C' },
  { case: 'the active pane', active: 'B', closed: 'B', expected: 'A' }
])(
  'closing the last tab of $case keeps focus unless it was focused',
  ({ active, closed, expected }) => {
    seedGroups(['A', 'B', 'C'], nestedLayout, active, 'none')

    useAppStore.getState().closeUnifiedTab(`tab-${closed}`)
    expect(useAppStore.getState().groupsByWorktree[WT].map((group) => group.id)).not.toContain(
      closed
    )
    expect(useAppStore.getState().activeGroupIdByWorktree[WT]).toBe(expected)
  }
)
