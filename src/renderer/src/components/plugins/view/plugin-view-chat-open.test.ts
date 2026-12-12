// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeRuntimeOwnedWorktree } from '@/store/slices/worktrees/worktree-owner.test-fixture'
import { useAppStore } from '@/store'
import { pluginChatOpenWasSuperseded } from './plugin-chat-open-intent'
import { resolvePluginChatWorkspace } from './plugin-chat-workspace'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { openPluginChat } from './plugin-view-chat-open'
import type { ChatOpenRequest } from './plugin-view-chat-open-operation'
import { cancelPendingChatOpen } from '@/lib/agent-session/open/chat-open-intent'
import { signalWorkspaceActivation } from '@/lib/workspace/activation/workspace-activation-signal'

afterEach(() => {
  if (vi.isFakeTimers()) {
    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  }
  vi.unstubAllGlobals()
  Reflect.deleteProperty(window, 'api')
  document.body.replaceChildren()
  useAppStore.setState(useAppStore.getInitialState(), true)
  signalWorkspaceActivation()
})

it('refuses ambiguous workspace twins and uses the paired owner for a nested SSH worktree', () => {
  const id = 'repo::/sample'
  const folder = makeFolderWorkspace({ id: 'sample', executionHostId: 'local' })
  const folderTwins = {
    worktreesByRepo: {},
    folderWorkspaces: [folder, { ...folder, executionHostId: 'runtime:fixture' as const }],
    projectGroups: []
  }
  expect(resolvePluginChatWorkspace(folderTwins, 'folder:sample')).toBe('ambiguous')
  expect(resolvePluginChatWorkspace(folderTwins, 'local|folder:sample')).toEqual({
    id: 'folder:sample',
    hostId: 'local'
  })
  expect(resolvePluginChatWorkspace(folderTwins, 'runtime:fixture|folder:sample')).toEqual({
    id: 'folder:sample',
    hostId: 'runtime:fixture'
  })
  expect(resolvePluginChatWorkspace(folderTwins, 'runtime:other|folder:sample')).toBeNull()
  const local = makeWorktree({ id, repoId: 'repo' })
  const paired = makeRuntimeOwnedWorktree({ id, repoId: 'paired', hostId: 'ssh:nested' }, 'fixture')
  expect(
    resolvePluginChatWorkspace(
      {
        worktreesByRepo: { repo: [local], paired: [paired] },
        folderWorkspaces: [],
        projectGroups: []
      },
      id
    )
  ).toBe('ambiguous')
  expect(
    resolvePluginChatWorkspace(
      { worktreesByRepo: { paired: [paired] }, folderWorkspaces: [], projectGroups: [] },
      id
    )
  ).toEqual({ id, hostId: 'runtime:fixture' })
  expect(
    resolvePluginChatWorkspace(
      { worktreesByRepo: {}, folderWorkspaces: [folder], projectGroups: [] },
      folderWorkspaceKey('sample')
    )
  ).toEqual({ id: folderWorkspaceKey('sample'), hostId: 'local' })
})

it('a newer tab pick in the starting workspace supersedes a cross-workspace recovery', () => {
  const state = useAppStore.getInitialState()
  const workspace = 'repo::/starting'
  const group = {
    id: 'group',
    worktreeId: workspace,
    activeTabId: 'tab-a',
    tabOrder: ['tab-a', 'tab-b']
  }
  const tabs = ['tab-a', 'tab-b'].map((id) => ({
    id,
    entityId: id,
    worktreeId: workspace,
    groupId: group.id,
    contentType: 'agent-session' as const,
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }))
  const initial = {
    ...state,
    activeWorktreeId: workspace,
    activeView: 'terminal' as const,
    groupsByWorktree: { [workspace]: [group] },
    activeGroupIdByWorktree: { [workspace]: group.id },
    unifiedTabsByWorktree: { [workspace]: tabs }
  }
  const superseded = pluginChatOpenWasSuperseded(
    initial,
    { id: 'repo::/target', hostId: 'local' },
    'target-chat'
  )
  expect(superseded(initial)).toBe(false)
  expect(superseded({ ...initial, unifiedTabsByWorktree: {} })).toBe(false)
  const emptied = {
    ...initial,
    groupsByWorktree: { [workspace]: [{ ...group, activeTabId: null }] },
    unifiedTabsByWorktree: {}
  }
  expect(superseded(emptied)).toBe(true)
  expect(superseded(emptied, initial, true)).toBe(false)
  expect(
    pluginChatOpenWasSuperseded(
      emptied,
      { id: 'repo::/target', hostId: 'local' },
      'target-chat'
    )(initial)
  ).toBe(true)
  expect(
    superseded({
      ...initial,
      groupsByWorktree: { [workspace]: [{ ...group, activeTabId: 'tab-b' }] }
    })
  ).toBe(true)
  expect(superseded({ ...initial, activeWorktreeId: 'repo::/another' })).toBe(true)
})

const START = 'repo::/start'
const TARGET = 'repo::/target'
const CHAT_TAB = {
  id: 'chat-tab',
  entityId: 'target-session',
  worktreeId: TARGET,
  groupId: 'target-group',
  executionHostId: 'local' as const,
  contentType: 'agent-session' as const,
  label: 'Fixture chat',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 0
}

function liveChatFixture(authorizeChatOpen: (id: string) => Promise<boolean>): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  useAppStore.setState({
    worktreesByRepo: {
      repo: [
        makeWorktree({ id: START, repoId: 'repo', hostId: 'local' }),
        makeWorktree({ id: TARGET, repoId: 'repo', hostId: 'local' })
      ]
    },
    activeWorktreeId: START,
    activeWorkspaceExecutionHostId: 'local',
    activeView: 'terminal',
    unifiedTabsByWorktree: { [TARGET]: [CHAT_TAB] },
    groupsByWorktree: {
      [TARGET]: [
        {
          id: CHAT_TAB.groupId,
          worktreeId: TARGET,
          activeTabId: CHAT_TAB.id,
          tabOrder: [CHAT_TAB.id]
        }
      ]
    },
    activeGroupIdByWorktree: { [TARGET]: CHAT_TAB.groupId }
  })
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      plugins: { authorizeChatOpen },
      runtime: { call: async () => ({ ok: true, result: {} }) }
    }
  })
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => {
    queueMicrotask(callback)
    return 1
  })
  const renderedChat = document.createElement('div')
  renderedChat.dataset.nativeChatTabId = CHAT_TAB.id
  renderedChat.checkVisibility = () => true
  document.body.append(renderedChat)
}

function request(requestId: string): ChatOpenRequest {
  return {
    requestId,
    kind: 'open-chat-session',
    workspaceId: TARGET,
    orcaSessionId: CHAT_TAB.entityId,
    restore: true
  }
}

it('does not switch workspaces when explicit selection lands as authorization settles', async () => {
  const permit = Promise.withResolvers<boolean>()
  const authorize = vi.fn(() => permit.promise)
  liveChatFixture(authorize)
  const result = openPluginChat(request('old'), new AbortController().signal)
  expect(authorize).toHaveBeenCalledWith('old')
  permit.resolve(true)
  queueMicrotask(cancelPendingChatOpen)
  expect(await result).toMatchObject({
    ok: true,
    chatOpen: { focused: false, restored: false, reason: 'superseded' }
  })
  expect(useAppStore.getState().activeWorktreeId).toBe(START)
})

it('continues shared navigation with the surviving caller after cancellations on either side', async () => {
  const permit = Promise.withResolvers<boolean>()
  liveChatFixture((id) => (id === 'first' ? permit.promise : Promise.resolve(id === 'survivor')))
  const first = new AbortController()
  const middle = new AbortController()
  const original = openPluginChat(request('first'), first.signal)
  const cancelled = openPluginChat(request('middle'), middle.signal)
  const survivor = openPluginChat(request('survivor'), new AbortController().signal)
  middle.abort()
  expect(await cancelled).toMatchObject({ requestId: 'middle', code: 'chat_open_unauthorized' })
  expect(useAppStore.getState().activeWorktreeId).toBe(START)
  first.abort()
  expect(await original).toMatchObject({ requestId: 'first', code: 'chat_open_unauthorized' })
  expect(await survivor).toEqual({
    requestId: 'survivor',
    ok: true,
    chatOpen: { focused: true, restored: false }
  })
  expect(useAppStore.getState().activeWorktreeId).toBe(TARGET)
  permit.resolve(true)
})
