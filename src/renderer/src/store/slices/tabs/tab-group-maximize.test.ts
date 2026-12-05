import { expect, it } from 'vitest'
import { useAppStore } from '../../index'
import { makeTabGroup } from './tab-group.test-fixture'
import { selectMaximizedGroupId } from './tab-group-maximize'

const WT = 'wt-toggle-maximize'

function seedSplit(): void {
  useAppStore.setState({
    groupsByWorktree: {
      [WT]: [
        makeTabGroup({ id: 'left', worktreeId: WT }),
        makeTabGroup({ id: 'right', worktreeId: WT })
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
}

// A stale maximize after focus moves would hide the newly focused group behind an old one.
it('drops the maximize when focus moves to another group', () => {
  seedSplit()
  useAppStore.getState().toggleTabGroupMaximize(WT)
  expect(selectMaximizedGroupId(useAppStore.getState(), WT)).toBe('left')

  useAppStore.getState().focusGroup(WT, 'right')
  expect(useAppStore.getState().maximizedGroupIdByWorktree[WT]).toBeUndefined()
})

it('restores the split on a second toggle and ignores a lone group', () => {
  seedSplit()
  useAppStore.getState().toggleTabGroupMaximize(WT)
  useAppStore.getState().toggleTabGroupMaximize(WT)
  expect(useAppStore.getState().maximizedGroupIdByWorktree[WT]).toBeUndefined()

  useAppStore.setState({
    groupsByWorktree: { [WT]: [makeTabGroup({ id: 'only', worktreeId: WT })] },
    layoutByWorktree: { [WT]: { type: 'leaf', groupId: 'only' } },
    activeGroupIdByWorktree: { [WT]: 'only' }
  })
  useAppStore.getState().toggleTabGroupMaximize(WT)
  expect(useAppStore.getState().maximizedGroupIdByWorktree[WT]).toBeUndefined()
})
