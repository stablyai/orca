import { expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'

const state = vi.hoisted(() => ({
  unifiedTabsByWorktree: {
    'folder:shared~other~f1': [
      {
        contentType: 'agent-session',
        entityId: 'chat',
        id: 'wrong',
        groupId: 'g',
        executionHostId: 'runtime:other'
      }
    ],
    'folder:shared~match~f1': [
      {
        contentType: 'agent-session',
        entityId: 'chat',
        id: 'right',
        groupId: 'g',
        executionHostId: 'local'
      }
    ]
  },
  setActiveView: vi.fn(),
  setActiveWorktree: vi.fn(),
  focusGroup: vi.fn(),
  activateTab: vi.fn(),
  setActiveTabType: vi.fn()
}))
vi.mock('@/store', () => ({ useAppStore: { getState: () => state } }))
vi.mock('@/components/native-chat/composer/focus/native-chat-composer-focus-intent', () => ({
  requestNativeChatComposerFocus: vi.fn()
}))
vi.mock('@/lib/workspace/ownership/window-ownership-client', () => ({
  isWorkspaceOwnedByThisWindow: () => true,
  isTabOwnedByThisWindow: () => true
}))
import { focusOpenSessionInTwinRow } from './twin-row-session-focus'

it('uses the matching host and publishes the exact twin identity for a question', () => {
  const onFocused = vi.fn()
  expect(
    focusOpenSessionInTwinRow('folder:f1', 'chat', { hostId: LOCAL_EXECUTION_HOST_ID, onFocused })
  ).toBe(true)
  expect(state.activateTab).toHaveBeenCalledExactlyOnceWith('right')
  expect(onFocused).toHaveBeenCalledExactlyOnceWith(
    'folder:shared~match~f1',
    LOCAL_EXECUTION_HOST_ID,
    'right'
  )
})

it('finds the right host even when another host has the same session in that twin', () => {
  state.activateTab.mockClear()
  state.unifiedTabsByWorktree['folder:shared~other~f1'].push({
    contentType: 'agent-session',
    entityId: 'chat',
    id: 'right-same',
    groupId: 'g',
    executionHostId: 'local'
  })
  const onFocused = vi.fn()
  expect(
    focusOpenSessionInTwinRow('folder:f1', 'chat', { hostId: LOCAL_EXECUTION_HOST_ID, onFocused })
  ).toBe(true)
  expect(state.activateTab).toHaveBeenCalledExactlyOnceWith('right-same')
  expect(onFocused).toHaveBeenCalledExactlyOnceWith(
    'folder:shared~other~f1',
    LOCAL_EXECUTION_HOST_ID,
    'right-same'
  )
})
