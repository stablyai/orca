import { beforeEach, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'

type TestTab = {
  id: string
  entityId: string
  worktreeId: string
  groupId: string
  contentType: string
  agentSessionAgent: string
  executionHostId?: string
}
const fixture = vi.hoisted(() => {
  const tabs: Record<string, TestTab[]> = {}
  return { tabs, activeTab: '', foreign: new Set<string>(), sessionOwner: 'main' }
})
const workspace = 'folder:home'
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      unifiedTabsByWorktree: fixture.tabs,
      activeWorktreeId: workspace,
      activeGroupIdByWorktree: { [workspace]: 'group' },
      groupsByWorktree: { [workspace]: [{ id: 'group', activeTabId: fixture.activeTab }] }
    })
  }
}))
vi.mock('@/lib/workspace/ownership/window-ownership-client', () => ({
  isWorkspaceOwnedByThisWindow: () => true,
  isTabOwnedByThisWindow: (_workspace: string, tabId: string) => !fixture.foreign.has(tabId),
  ownerWindowKeyOfAgentSession: () => fixture.sessionOwner,
  getWindowOwnershipSnapshot: () => ({ claims: [], ownerByWorkspace: {} }),
  currentWindowKey: () => 'main'
}))
vi.mock('@/lib/agent-session/open/open-existing-structured-session', () => ({
  defaultDeps: { activate: vi.fn(), tabs: vi.fn(), refresh: vi.fn(), reveal: vi.fn() }
}))
vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  structuredSessionOpenFeedback: {}
}))
vi.mock('@/lib/agent-session/open/session-open-deps', () => ({ sessionOpenDeps: () => undefined }))
import { questionHomeOwned, questionOpenedDestination } from './bot-question-destination'
import { questionSessionOpenDeps } from './bot-question-session-deps'
const tab = (id: string): TestTab => ({
  id,
  entityId: 'chat',
  worktreeId: workspace,
  groupId: 'group',
  contentType: 'agent-session',
  agentSessionAgent: 'claude',
  executionHostId: 'local'
})
const result = (id: string) => ({
  kind: 'opened' as const,
  target: { worktreeId: workspace, sessionId: 'chat' },
  tab: { id, sessionId: 'chat' }
})
beforeEach(() => {
  fixture.tabs = {}
  fixture.foreign.clear()
  fixture.sessionOwner = 'main'
  fixture.activeTab = ''
})
it.each([
  { ids: ['foreign', 'agent-chat-tab-v1-resumed'] },
  { ids: ['agent-chat-tab-v1-resumed', 'foreign'] }
])('selects the local resumed ID regardless of ordering', ({ ids }) => {
  fixture.tabs[workspace] = ids.map(tab)
  fixture.foreign.add('foreign')
  const deps = questionSessionOpenDeps(LOCAL_EXECUTION_HOST_ID)
  expect(
    deps
      .tabs({ worktreeId: workspace, sessionId: 'chat' }, { kind: 'local' })
      .map((entry) => entry.id)
  ).toEqual(['agent-chat-tab-v1-resumed'])
  expect(
    questionHomeOwned(useAppStore.getState(), workspace, LOCAL_EXECUTION_HOST_ID, 'chat')
  ).toBe(true)
  fixture.activeTab = 'agent-chat-tab-v1-resumed'
  expect(
    questionOpenedDestination(result('agent-chat-tab-v1-resumed'), LOCAL_EXECUTION_HOST_ID, 'chat')
  ).toEqual({
    workspaceId: workspace,
    hostId: LOCAL_EXECUTION_HOST_ID,
    tabId: 'agent-chat-tab-v1-resumed'
  })
  fixture.foreign.add('agent-chat-tab-v1-resumed')
  expect(
    questionOpenedDestination(result('agent-chat-tab-v1-resumed'), LOCAL_EXECUTION_HOST_ID, 'chat')
  ).toBeNull()
})
it('refuses all-foreign tabs and permits a new local chat', () => {
  fixture.tabs[workspace] = [tab('foreign')]
  fixture.foreign.add('foreign')
  expect(
    questionHomeOwned(useAppStore.getState(), workspace, LOCAL_EXECUTION_HOST_ID, 'chat')
  ).toBe(false)
  fixture.tabs[workspace] = []
  expect(
    questionHomeOwned(useAppStore.getState(), workspace, LOCAL_EXECUTION_HOST_ID, 'chat')
  ).toBe(true)
  fixture.tabs[workspace] = [{ ...tab('other-host'), executionHostId: 'runtime:remote' }]
  expect(
    questionHomeOwned(useAppStore.getState(), workspace, LOCAL_EXECUTION_HOST_ID, 'chat')
  ).toBe(true)
  fixture.tabs[workspace] = [tab('new-local')]
  fixture.activeTab = 'new-local'
  expect(questionOpenedDestination(result('new-local'), LOCAL_EXECUTION_HOST_ID, 'chat')).toEqual({
    workspaceId: workspace,
    hostId: LOCAL_EXECUTION_HOST_ID,
    tabId: 'new-local'
  })
  fixture.tabs[workspace] = []
  fixture.sessionOwner = 'other'
  expect(
    questionHomeOwned(useAppStore.getState(), workspace, LOCAL_EXECUTION_HOST_ID, 'chat')
  ).toBe(false)
})

it('refuses an ambiguous old ownership snapshot with an opaque remote tab', () => {
  const snapshot = {
    claims: [],
    ownerByWorkspace: {},
    splitByWorkspace: {
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, workspace)]: [
        { windowKey: 'other', tabIds: ['agent-chat-tab-v1-opaque'] }
      ]
    }
  }
  expect(
    questionHomeOwned(useAppStore.getState(), workspace, LOCAL_EXECUTION_HOST_ID, 'chat', snapshot)
  ).toBe(false)
})

it('does not let a foreign Home tab mask a locally owned twin', () => {
  fixture.tabs[workspace] = [tab('foreign')]
  fixture.foreign.add('foreign')
  const twin = 'folder:shared~share~home'
  fixture.tabs[twin] = [{ ...tab('local-twin'), worktreeId: twin }]
  expect(
    questionHomeOwned(useAppStore.getState(), workspace, LOCAL_EXECUTION_HOST_ID, 'chat')
  ).toBe(true)
})
