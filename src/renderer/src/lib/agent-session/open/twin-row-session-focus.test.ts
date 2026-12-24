import { beforeEach, expect, it, vi } from 'vitest'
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
vi.mock('@/lib/workspace/ownership/window-ownership-client', () => ({
  isWorkspaceOwnedByThisWindow: () => true,
  isTabOwnedByThisWindow: (_workspace: string, tabId: string) => !fixture.foreign.has(tabId)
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
