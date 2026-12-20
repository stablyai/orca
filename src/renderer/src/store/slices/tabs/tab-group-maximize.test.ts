import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '../../index'
import { createNativeChatSurfaceEntriesSelector } from '@/components/native-chat/pane/routing/NativeChatSurfaceHost'
import { KEYBINDING_DEFINITIONS } from '../../../../../shared/keybindings/definitions'
import { bindingsOverlap } from '../../../../../shared/keybindings/effective'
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

// Window-level chat host keeps sibling groups mounted while hidden so composer state survives maximize/restore.
it('hides non-maximized groups in place in the window-level chat host selector and restores them on unmaximize', () => {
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
  expect(
    selectEntries(useAppStore.getState(), WT, true).map((e) => [e.groupId, e.isActive])
  ).toEqual([
    ['left', true],
    ['right', true]
  ])

  useAppStore.getState().toggleTabGroupMaximize(WT, 'right')
  const maximizedEntries = selectEntries(useAppStore.getState(), WT, true)
  expect(
    maximizedEntries.map((e) => [e.groupId, e.isActive, e.isFocusedGroup, e.hasSplitGroups])
  ).toEqual([
    ['left', false, false, false],
    ['right', true, true, false]
  ])

  useAppStore.getState().toggleTabGroupMaximize(WT, 'right')
  expect(
    selectEntries(useAppStore.getState(), WT, true).map((e) => [e.groupId, e.isActive])
  ).toEqual([
    ['left', true],
    ['right', true]
  ])
})

it('reports Settings conflict overlap against editor.save when bound to Mod+S', () => {
  const maximizeDef = KEYBINDING_DEFINITIONS.find((def) => def.id === 'tabGroup.toggleMaximize')
  const saveDef = KEYBINDING_DEFINITIONS.find((def) => def.id === 'editor.save')
  expect(maximizeDef).toBeDefined()
  expect(saveDef).toBeDefined()
  expect(bindingsOverlap(maximizeDef!, 'Mod+S', saveDef!, 'Mod+S', 'darwin')).toBe(true)
})
