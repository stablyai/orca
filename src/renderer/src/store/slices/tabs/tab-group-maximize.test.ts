import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '../../index'
import { createNativeChatSurfaceEntriesSelector } from '@/components/native-chat/pane/routing/NativeChatSurfaceHost'
import { makeStructuredChatTab, makeTabGroup } from './tab-group.test-fixture'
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

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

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

// Window-level chat host must hide sibling groups while another group is maximized, and restore them on collapse.
it('hides non-maximized groups in the window-level chat host selector and restores them on unmaximize', () => {
  const leftChat = makeStructuredChatTab({
    id: 'tab-left',
    worktreeId: WT,
    groupId: 'left',
    entityId: 'session-left',
    executionHostId: 'local'
  })
  const rightChat = makeStructuredChatTab({
    id: 'tab-right',
    worktreeId: WT,
    groupId: 'right',
    entityId: 'session-right',
    executionHostId: 'local'
  })
  useAppStore.setState({
    unifiedTabsByWorktree: { [WT]: [leftChat, rightChat] },
    groupsByWorktree: {
      [WT]: [
        makeTabGroup({
          id: 'left',
          worktreeId: WT,
          activeTabId: leftChat.id,
          tabOrder: [leftChat.id]
        }),
        makeTabGroup({
          id: 'right',
          worktreeId: WT,
          activeTabId: rightChat.id,
          tabOrder: [rightChat.id]
        })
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

  const selectEntries = createNativeChatSurfaceEntriesSelector()
  expect(selectEntries(useAppStore.getState(), WT, true).map((e) => e.groupId)).toEqual([
    'left',
    'right'
  ])

  useAppStore.getState().toggleTabGroupMaximize(WT, 'right')
  const maximizedEntries = selectEntries(useAppStore.getState(), WT, true)
  expect(maximizedEntries.map((e) => e.groupId)).toEqual(['right'])
  expect(maximizedEntries[0]?.hasSplitGroups).toBe(false)

  useAppStore.getState().toggleTabGroupMaximize(WT, 'right')
  expect(selectEntries(useAppStore.getState(), WT, true).map((e) => e.groupId)).toEqual([
    'left',
    'right'
  ])
})
