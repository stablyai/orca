// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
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
import { makeTabGroup, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import {
  beginLayoutFramePositions,
  endLayoutFramePositions,
  noteLayoutFramePosition
} from '@/runtime/workspace-layout/frames/layout-frame-position'
import { makeSnapshot } from '@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { selectFocusedTab } from '@/lib/focused-chat-workers'
import { useTabGroupActivationCommands } from '@/components/tab-group/workspace-model/useTabGroupActivationCommands'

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

it('refuses ambiguous worktree IDs and keeps a nested SSH worktree with its paired owner', () => {
  const id = 'repo::/sample'
  const local = makeWorktree({ id, repoId: 'repo' })
  const paired = makeRuntimeOwnedWorktree({ id, repoId: 'paired', hostId: 'ssh:nested' }, 'fixture')
  expect(
    resolvePluginChatWorkspace(
      {
        worktreesByRepo: { repo: [local], paired: [paired] },
        folderWorkspaces: [],
        repos: [],
        projectGroups: []
      },
      id
    )
  ).toBe('ambiguous')
  expect(
    resolvePluginChatWorkspace(
      { worktreesByRepo: { paired: [paired] }, folderWorkspaces: [], projectGroups: [], repos: [] },
      id
    )
  ).toEqual({ id, hostId: 'runtime:fixture' })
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

function liveChatFixture(
  authorizeChatOpen: (id: string) => Promise<boolean>,
  call = async (_request: { method: string }): Promise<unknown> => ({ ok: true, result: {} })
): HTMLElement {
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
      runtime: { call }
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
  return renderedChat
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

it.each([
  { hosts: ['local', 'runtime:fixture'], outcome: 'focused' },
  { hosts: ['runtime:fixture', 'local'], outcome: 'focused' },
  { hosts: ['runtime:fixture'], outcome: 'unsupported' },
  { hosts: ['local', 'local', 'runtime:fixture'], outcome: 'ambiguous_workspace' },
  { hosts: ['runtime:fixture', 'runtime:other'], outcome: 'ambiguous_workspace' }
] as const)('resolves $hosts to $outcome for a shared folder ID', async ({ hosts, outcome }) => {
  liveChatFixture(async () => true)
  const workspaceId = folderWorkspaceKey('sample')
  const localTab = { ...CHAT_TAB, worktreeId: workspaceId }
  const remoteTab = { ...localTab, id: 'remote-chat', executionHostId: 'runtime:fixture' as const }
  useAppStore.setState({
    folderWorkspaces: hosts.map((executionHostId, index) =>
      makeFolderWorkspace({ id: 'sample', executionHostId, folderPath: `/sample-${index}` })
    ),
    unifiedTabsByWorktree: { [workspaceId]: [remoteTab, localTab] },
    groupsByWorktree: {
      [workspaceId]: [
        makeTabGroup({
          id: localTab.groupId,
          worktreeId: workspaceId,
          activeTabId: remoteTab.id,
          tabOrder: [remoteTab.id, localTab.id]
        })
      ]
    },
    activeGroupIdByWorktree: { [workspaceId]: localTab.groupId }
  })

  const reply = await openPluginChat(
    { ...request('folder'), workspaceId },
    new AbortController().signal
  )
  const state = useAppStore.getState()
  if (outcome === 'focused') {
    expect(reply).toMatchObject({ ok: true, chatOpen: { focused: true, restored: false } })
    expect(state.activeWorktreeId).toBe(workspaceId)
    expect(state.activeWorkspaceExecutionHostId).toBe('local')
    expect(selectFocusedTab(state, workspaceId)?.id).toBe(localTab.id)
  } else {
    expect(reply).toMatchObject(
      outcome === 'unsupported'
        ? { ok: true, chatOpen: { focused: false, restored: false, reason: 'unsupported' } }
        : { ok: false, code: 'ambiguous_workspace' }
    )
    expect(state.activeWorktreeId).toBe(START)
  }
})

it('coalesces concurrent recovery and selects the original session among same-title chats', async () => {
  const sibling = { ...CHAT_TAB, id: 'sibling-tab', entityId: 'sibling-session' }
  const frameSeq = 2
  let reveals = 0
  liveChatFixture(
    async () => true,
    async ({ method }) => {
      if (method === 'agentSession.reveal') {
        reveals++
        return {
          ok: true,
          result: { ok: true, sessionId: CHAT_TAB.entityId, workspaceId: TARGET, frameSeq }
        }
      }
      if (method === 'session.tabs.list') {
        return { ok: true, result: makeSnapshot([], { worktree: TARGET }) }
      }
      return { ok: true, result: { ok: true } }
    }
  )
  const group = makeTabGroup({
    id: CHAT_TAB.groupId,
    worktreeId: TARGET,
    activeTabId: sibling.id,
    tabOrder: [sibling.id]
  })
  useAppStore.setState({
    unifiedTabsByWorktree: { [TARGET]: [sibling] },
    groupsByWorktree: { [TARGET]: [group] }
  })
  beginLayoutFramePositions()
  try {
    const signal = new AbortController().signal
    const replies = Promise.all([
      openPluginChat(request('first-recovery'), signal),
      openPluginChat(request('second-recovery'), signal)
    ])
    // The committed reveal can answer before the window draws its frame.
    await vi.advanceTimersByTimeAsync(0)
    expect(reveals).toBe(1)
    expect(useAppStore.getState().activeWorktreeId).toBe(START)
    useAppStore.setState({
      unifiedTabsByWorktree: { [TARGET]: [sibling, CHAT_TAB] },
      groupsByWorktree: { [TARGET]: [{ ...group, tabOrder: [sibling.id, CHAT_TAB.id] }] }
    })
    noteLayoutFramePosition(frameSeq)
    expect(await replies).toMatchObject([
      { ok: true, chatOpen: { focused: true, restored: true } },
      { ok: true, chatOpen: { focused: true } }
    ])
    expect(selectFocusedTab(useAppStore.getState(), TARGET)?.entityId).toBe(CHAT_TAB.entityId)
  } finally {
    endLayoutFramePositions()
  }
})

it('rejects a paired workspace without superseding a local open for the same session', async () => {
  const permit = Promise.withResolvers<boolean>()
  liveChatFixture(() => permit.promise)
  const remoteId = 'paired::/target'
  const { worktreesByRepo } = useAppStore.getState()
  useAppStore.setState({
    worktreesByRepo: {
      ...worktreesByRepo,
      paired: [makeRuntimeOwnedWorktree({ id: remoteId, repoId: 'paired' }, 'fixture')]
    }
  })
  const signal = new AbortController().signal
  const local = openPluginChat(request('local'), signal)
  expect(await openPluginChat({ ...request('paired'), workspaceId: remoteId }, signal)).toEqual({
    requestId: 'paired',
    ok: true,
    chatOpen: { focused: false, restored: false, reason: 'unsupported' }
  })
  permit.resolve(true)
  expect(await local).toMatchObject({ ok: true, chatOpen: { focused: true, restored: false } })
  expect(selectFocusedTab(useAppStore.getState(), TARGET)?.id).toBe(CHAT_TAB.id)
})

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

it.each([
  { visible: true, expected: { focused: true, restored: false } },
  {
    visible: false,
    expected: { focused: false, restored: false, reason: 'host-unreachable' }
  }
])(
  'reports the committed chat at the deadline when visibility is $visible',
  async ({ visible, expected }) => {
    const permit = Promise.withResolvers<boolean>()
    const surface = liveChatFixture(() => permit.promise)
    surface.checkVisibility = () => visible
    vi.stubGlobal('requestAnimationFrame', () => 1)
    const result = openPluginChat(request('late'), new AbortController().signal)
    await vi.advanceTimersByTimeAsync(9_950)
    permit.resolve(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(selectFocusedTab(useAppStore.getState(), TARGET)?.id).toBe(CHAT_TAB.id)
    expect(useAppStore.getState().activeWorktreeId).toBe(TARGET)
    await vi.advanceTimersByTimeAsync(50)
    expect(await result).toEqual({ requestId: 'late', ok: true, chatOpen: expected })
  }
)

it.each([false, undefined])(
  'keeps the workspace when authorization replies %s near the deadline',
  async (allowed) => {
    const permit = Promise.withResolvers<boolean>()
    liveChatFixture(() => permit.promise)
    const result = openPluginChat(request('guarded'), new AbortController().signal)
    await vi.advanceTimersByTimeAsync(9_950)
    if (allowed !== undefined) {
      permit.resolve(allowed)
    }
    await vi.advanceTimersByTimeAsync(50)
    expect(await result).toMatchObject(
      allowed === undefined
        ? { ok: true, chatOpen: { focused: false, restored: false, reason: 'host-unreachable' } }
        : { ok: false, code: 'chat_open_unauthorized' }
    )
    expect(useAppStore.getState().activeWorktreeId).toBe(START)
    permit.resolve(true)
  }
)

it.each(['cancelled', 'replaced'] as const)(
  'lets a %s request lose its visible acknowledgement at the deadline',
  async (action) => {
    const permit = Promise.withResolvers<boolean>()
    liveChatFixture((id) => (id === 'old' ? permit.promise : Promise.resolve(true)))
    vi.stubGlobal('requestAnimationFrame', () => 1)
    const caller = new AbortController()
    const old = openPluginChat(request('old'), caller.signal)
    await vi.advanceTimersByTimeAsync(9_950)
    permit.resolve(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(useAppStore.getState().activeWorktreeId).toBe(TARGET)
    vi.advanceTimersByTime(50)
    if (action === 'cancelled') {
      caller.abort()
      expect(await old).toMatchObject({ ok: false, code: 'chat_open_unauthorized' })
    } else {
      const newer = openPluginChat(
        { ...request('new'), restore: false },
        new AbortController().signal
      )
      expect(await old).toMatchObject({
        ok: true,
        chatOpen: { focused: false, restored: false, reason: 'superseded' }
      })
      await vi.advanceTimersByTimeAsync(200)
      expect(await newer).toMatchObject({ ok: true, chatOpen: { focused: true } })
    }
  }
)

it.each(['terminal', 'missing-terminal'])(
  'respects terminal selection while opening a chat when collapsing %s',
  async (terminalId) => {
    const permit = Promise.withResolvers<boolean>()
    liveChatFixture(() => permit.promise)
    const terminal = makeUnifiedTab({ id: 'terminal', worktreeId: START, groupId: 'start-group' })
    const group = makeTabGroup({
      id: terminal.groupId,
      worktreeId: START,
      activeTabId: terminal.id,
      tabOrder: [terminal.id]
    })
    const state = useAppStore.getState()
    useAppStore.setState({
      activeTabId: terminal.entityId,
      groupsByWorktree: { ...state.groupsByWorktree, [START]: [group] },
      unifiedTabsByWorktree: { ...state.unifiedTabsByWorktree, [START]: [terminal] },
      activeGroupIdByWorktree: { ...state.activeGroupIdByWorktree, [START]: group.id }
    })
    const { result: commands, unmount } = renderHook(() =>
      useTabGroupActivationCommands({
        groupId: group.id,
        worktreeId: START,
        groupTabs: [terminal],
        worktreeState: {
          groups: [group],
          groupTabs: [terminal],
          terminalTabs: [],
          browserTabs: [],
          expandedPaneByTabId: {},
          terminalLayoutsByTabId: {},
          generatedTabTitlesEnabled: false,
          mobileEmulatorEnabled: false
        }
      })
    )
    try {
      const reply = openPluginChat(request('pending'), new AbortController().signal)
      expect(selectFocusedTab(useAppStore.getState(), START)?.id).toBe(terminal.id)
      act(() => commands.current.toggleTerminalPaneExpand(terminalId))
      permit.resolve(true)
      const valid = terminalId === terminal.entityId
      expect(await reply).toMatchObject({
        ok: true,
        chatOpen: valid
          ? { focused: false, restored: false, reason: 'superseded' }
          : { focused: true, restored: false }
      })
      expect(useAppStore.getState().activeWorktreeId).toBe(valid ? START : TARGET)
      if (valid) {
        expect(selectFocusedTab(useAppStore.getState(), START)?.id).toBe(terminal.id)
      }
    } finally {
      unmount()
    }
  }
)
