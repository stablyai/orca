import { beforeEach, expect, it, vi } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type * as WindowOwnership from '@/lib/workspace/ownership/window-ownership-client'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

type TestTab = {
  worktreeId: string
  contentType: string
  entityId: string
  id: string
  groupId: string
  executionHostId?: string
}
type TestFolder = {
  id: string
  projectGroupId: string | null
  connectionId: string | null
  executionHostId: string | null
}
const fixture = vi.hoisted(() => {
  const tabs: Record<string, TestTab[]> = {}
  const folders: TestFolder[] = []
  return {
    tabs,
    folders,
    foreign: new Set<string>(),
    setActiveView: vi.fn(),
    setActiveWorktree: vi.fn(),
    focusGroup: vi.fn(),
    activateTab: vi.fn(),
    setActiveTabType: vi.fn()
  }
})
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      ...fixture,
      unifiedTabsByWorktree: fixture.tabs,
      folderWorkspaces: fixture.folders
    })
  }
}))
vi.mock('@/components/native-chat/composer/focus/native-chat-composer-focus-intent', () => ({
  requestNativeChatComposerFocus: vi.fn()
}))
vi.mock('@/lib/workspace/ownership/window-ownership-client', async (importOriginal) => ({
  ...(await importOriginal<typeof WindowOwnership>()),
  isWorkspaceOwnedByThisWindow: () => true,
  isTabOwnedByThisWindow: (workspace: string, tabId: string) =>
    !fixture.foreign.has(tabId) && !fixture.foreign.has(`${workspace}:${tabId}`)
}))
import { focusOpenSessionInTwinRow } from './twin-row-session-focus'
const workspace = 'folder:shared~share~f1'
const remote = toRuntimeExecutionHostId('remote')
const tab = (id: string, executionHostId?: string): TestTab => ({
  worktreeId: workspace,
  contentType: 'agent-session',
  entityId: 'chat',
  id,
  groupId: 'g',
  executionHostId
})
beforeEach(() => {
  fixture.tabs = {}
  fixture.folders = []
  fixture.foreign.clear()
  vi.clearAllMocks()
})
it.each([
  { order: 'foreign-first', ids: ['foreign', 'local'] },
  { order: 'local-first', ids: ['local', 'foreign'] }
])('chooses the owned tab in $order order', ({ ids }) => {
  fixture.tabs[workspace] = ids.map((id) => tab(id, LOCAL_EXECUTION_HOST_ID))
  fixture.foreign.add('foreign')
  const onFocused = vi.fn()
  expect(
    focusOpenSessionInTwinRow('folder:f1', 'chat', { hostId: LOCAL_EXECUTION_HOST_ID, onFocused })
  ).toBe(true)
  expect(onFocused).toHaveBeenCalledExactlyOnceWith(workspace, LOCAL_EXECUTION_HOST_ID, 'local')
})
it('rejects every foreign tab', () => {
  fixture.tabs[workspace] = [tab('foreign', LOCAL_EXECUTION_HOST_ID)]
  fixture.foreign.add('foreign')
  expect(
    focusOpenSessionInTwinRow('folder:f1', 'chat', {
      hostId: LOCAL_EXECUTION_HOST_ID,
      onFocused: vi.fn()
    })
  ).toBe(false)
})
it('activates the owned workspace when an earlier foreign workspace has the same tab ID', () => {
  fixture.tabs['folder:f1'] = [{ ...tab('same', LOCAL_EXECUTION_HOST_ID), worktreeId: 'folder:f1' }]
  fixture.tabs[workspace] = [tab('same', LOCAL_EXECUTION_HOST_ID)]
  fixture.foreign.add('folder:f1:same')
  const store = createTestStore()
  const storedTab = (worktreeId: string): Tab => ({
    id: 'same',
    worktreeId,
    groupId: 'g',
    contentType: 'agent-session',
    entityId: 'chat',
    label: 'Chat',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    isPinned: false,
    isPreview: false
  })
  store.setState({
    unifiedTabsByWorktree: {
      'folder:f1': [storedTab('folder:f1')],
      [workspace]: [storedTab(workspace)]
    },
    activeGroupIdByWorktree: { 'folder:f1': 'g', [workspace]: 'g' },
    groupsByWorktree: {
      'folder:f1': [{ id: 'g', worktreeId: 'folder:f1', activeTabId: 'same', tabOrder: ['same'] }],
      [workspace]: [{ id: 'g', worktreeId: workspace, activeTabId: 'same', tabOrder: ['same'] }]
    }
  })
  fixture.activateTab.mockImplementation(store.getState().activateTab)
  const onFocused = vi.fn()
  expect(
    focusOpenSessionInTwinRow('folder:f1', 'chat', { hostId: LOCAL_EXECUTION_HOST_ID, onFocused })
  ).toBe(true)
  expect(fixture.activateTab).toHaveBeenCalledExactlyOnceWith('same', { worktreeId: workspace })
  expect(store.getState().unifiedTabsByWorktree[workspace]?.[0]?.lastFocusedAt).toBeDefined()
  expect(store.getState().unifiedTabsByWorktree['folder:f1']?.[0]?.lastFocusedAt).toBeUndefined()
  expect(onFocused).toHaveBeenCalledExactlyOnceWith(workspace, LOCAL_EXECUTION_HOST_ID, 'same')
})
it('resolves an unstamped remote tab from its workspace and rejects it for local', () => {
  fixture.tabs[workspace] = [tab('remote')]
  fixture.folders = [
    { id: 'shared~share~f1', projectGroupId: null, connectionId: null, executionHostId: remote }
  ]
  expect(
    focusOpenSessionInTwinRow('folder:f1', 'chat', {
      hostId: LOCAL_EXECUTION_HOST_ID,
      onFocused: vi.fn()
    })
  ).toBe(false)
  const onFocused = vi.fn()
  expect(focusOpenSessionInTwinRow('folder:f1', 'chat', { hostId: remote, onFocused })).toBe(true)
  expect(onFocused).toHaveBeenCalledExactlyOnceWith(workspace, remote, 'remote')
})
it('rejects an unstamped tab whose workspace host is unknown', () => {
  fixture.tabs[workspace] = [tab('ambiguous')]
  expect(
    focusOpenSessionInTwinRow('folder:f1', 'chat', {
      hostId: LOCAL_EXECUTION_HOST_ID,
      onFocused: vi.fn()
    })
  ).toBe(false)
})
