// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useAppStore } from '@/store'
import type {
  AgentStatusPayload,
  AgentStatusTiming
} from '@/store/slices/agent-status/contracts/agent-status-contract'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { createDisplayedChatOrder, useWorkspaceChatOrder } from './use-workspace-chat-order'
import { useAgentPresentation } from './useWorktreeAgentRows'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import {
  AUTO_CHAT_ORDER_KEY,
  moveWorkspaceChat,
  orderedWorkspaceChats,
  readChatPreference,
  readManualChatOrder,
  workspaceChatOrderKey,
  writeChatPreference
} from './workspace-chat-order'

it('restores each workspace’s manual order after showing the same chats by message time', () => {
  const alpha = workspaceChatOrderKey(composeWorktreeHostIdentity('local', 'alpha'))
  const beta = workspaceChatOrderKey(composeWorktreeHostIdentity('local', 'beta'))
  const ids = ['a', 'b', 'c', 'empty']
  moveWorkspaceChat(alpha, ids, 'empty', 'a')
  moveWorkspaceChat(beta, ids, 'c', 'b')
  const restored = (key: string) => readManualChatOrder(readChatPreference(key))
  const times = new Map([
    ['a', 10],
    ['b', 20],
    ['c', 20]
  ])
  expect(orderedWorkspaceChats(ids, restored(beta), (id) => times.get(id))).toEqual([
    'c',
    'b',
    'a',
    'empty'
  ])
  expect(orderedWorkspaceChats(ids, restored(alpha))).toEqual(['empty', 'a', 'b', 'c'])
  expect(orderedWorkspaceChats(ids, restored(beta))).toEqual(['a', 'c', 'b', 'empty'])
})

it('uses only valid prompt and reply clocks when the published message clock is unusable', () => {
  const now = 1000
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  const workspace = 'folder:legacy-clocks'
  const ids = ['tool', 'empty', 'ask', 'answer', 'next-prompt']
  const tabs = ids.map((id) => makeStructuredChatTab({ id, entityId: id, worktreeId: workspace }))
  useAppStore.setState({ unifiedTabsByWorktree: { [workspace]: tabs } })
  const roots = ids.map(chatPaneKey)
  function update(
    id: string,
    payload: Partial<AgentStatusPayload>,
    timing: AgentStatusTiming,
    provider = id
  ) {
    useAppStore
      .getState()
      .setAgentStatus(
        chatPaneKey(id),
        { agentType: 'codex', state: 'done', prompt: '', ...payload },
        undefined,
        { updatedAt: now, ...timing },
        { worktreeId: workspace, tabId: id },
        { providerSession: { key: 'session_id', id: provider } }
      )
  }
  update(
    'tool',
    { lastAssistantMessage: 'tool', lastAssistantMessageIsToolOutput: true },
    { turnEndedAt: 900 }
  )
  update('empty', {}, { latestMessageAt: Infinity })
  update('ask', { prompt: 'Question' }, { latestMessageAt: 0, turnStartedAt: 100 })
  update(
    'answer',
    { lastAssistantMessage: 'Reply' },
    { latestMessageAt: Number.NaN, turnEndedAt: 200 }
  )
  update(
    'next-prompt',
    { prompt: 'Next', lastAssistantMessage: 'Previous reply' },
    { turnStartedAt: 300, turnEndedAt: 200 }
  )
  window.localStorage.setItem(AUTO_CHAT_ORDER_KEY, 'true')
  const displayed = createDisplayedChatOrder()
  const view = renderHook(() => useWorkspaceChatOrder(workspace, 'local', roots, displayed))
  try {
    const expected = ['next-prompt', 'answer', 'ask', 'tool', 'empty'].map(chatPaneKey)
    expect(view.result.current.ordered).toEqual(expected)
    act(() => update('next-prompt', { state: 'working', toolName: 'Read' }, { updatedAt: now + 1 }))
    expect(view.result.current.ordered).toEqual(expected)
    act(() =>
      update(
        'ask',
        { state: 'working', prompt: 'Follow-up' },
        { updatedAt: now + 2, turnStartedAt: 450 }
      )
    )
    expect(view.result.current.ordered).toEqual(
      ['ask', 'next-prompt', 'answer', 'tool', 'empty'].map(chatPaneKey)
    )
    act(() => update('next-prompt', { state: 'working' }, { updatedAt: now + 3 }, 'replacement'))
    const replacement = useAppStore.getState().agentStatusByPaneKey.get(chatPaneKey('next-prompt'))
    expect(replacement?.fallbackMessageAt).toBeUndefined()
    expect(view.result.current.ordered).toEqual(
      ['ask', 'answer', 'next-prompt', 'tool', 'empty'].map(chatPaneKey)
    )
  } finally {
    view.unmount()
    window.localStorage.removeItem(AUTO_CHAT_ORDER_KEY)
  }
})

afterEach(() => {
  vi.useRealTimers()
})

it('keeps unsaved ties in visible order after manual ties and puts invalid message clocks last', () => {
  const visible = [
    'new-z',
    'saved-a',
    'new-y',
    'saved-b',
    'zero',
    'missing',
    'negative',
    'nan',
    'infinite'
  ]
  const times = new Map(visible.slice(0, 4).map((id) => [id, 23] as const))
  const invalid = new Map([
    ['zero', 0],
    ['negative', -10],
    ['nan', Number.NaN],
    ['infinite', Infinity]
  ])
  const time = (id: string) => times.get(id) ?? invalid.get(id)
  expect(orderedWorkspaceChats(visible, [], time)).toEqual(visible)
  expect(orderedWorkspaceChats(visible, ['saved-b', 'saved-a'], time)).toEqual([
    'saved-b',
    'saved-a',
    'new-z',
    'new-y',
    'zero',
    'missing',
    'negative',
    'nan',
    'infinite'
  ])
})

it('keeps displayed message ties when the workspace projection reorders its roots', () => {
  const now = 1000
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  const worktreeId = 'folder:message-ties'
  const orderKey = workspaceChatOrderKey(composeWorktreeHostIdentity('local', worktreeId))
  const tabs = ['first', 'second', 'third', 'new'].map((id) =>
    makeStructuredChatTab({ id, entityId: id, worktreeId })
  )
  useAppStore.setState({ unifiedTabsByWorktree: { [worktreeId]: tabs } })
  function update(id: string, updatedAt: number, latestMessageAt?: number, toolName?: string) {
    useAppStore
      .getState()
      .setAgentStatus(
        chatPaneKey(id),
        { agentType: 'codex', state: toolName ? 'working' : 'done', prompt: id, toolName },
        undefined,
        { updatedAt, stateStartedAt: updatedAt, latestMessageAt },
        { worktreeId, tabId: id }
      )
  }
  update('first', now, 100)
  update('second', now, 200)
  update('third', now, 200)
  window.localStorage.setItem(AUTO_CHAT_ORDER_KEY, 'true')
  const displayed = createDisplayedChatOrder()
  const mount = () =>
    renderHook(() => {
      const roots = useAgentPresentation(`list\0${worktreeId}`, (projection) =>
        projection.display.roots(worktreeId)
      )
      return { roots, ...useWorkspaceChatOrder(worktreeId, 'local', roots, displayed) }
    })
  let view = mount()
  const expectOrder = (...ids: string[]) =>
    expect(view.result.current.ordered).toEqual(ids.map(chatPaneKey))
  try {
    expectOrder('second', 'third', 'first')
    const initialRoots = view.result.current.roots
    act(() => update('second', now + 1, undefined, 'Read'))
    expect(view.result.current.roots).not.toEqual(initialRoots)
    expectOrder('second', 'third', 'first')
    act(() => update('second', now + 2))
    expect(view.result.current.roots).not.toEqual(initialRoots)
    expectOrder('second', 'third', 'first')
    view.unmount()
    view = mount()
    expectOrder('second', 'third', 'first')
    act(() => update('new', now + 3, 200))
    expectOrder('second', 'third', 'new', 'first')
    act(() => useAppStore.getState().removeAgentStatus(chatPaneKey('second')))
    expectOrder('third', 'new', 'first')
    act(() => update('second', now + 4, 200))
    expectOrder('third', 'new', 'second', 'first')
    act(() => writeChatPreference(orderKey, JSON.stringify(['second', 'third'].map(chatPaneKey))))
    expectOrder('second', 'third', 'new', 'first')
    act(() => update('first', now + 5, 300))
    expectOrder('first', 'second', 'third', 'new')
  } finally {
    view.unmount()
    window.localStorage.removeItem(AUTO_CHAT_ORDER_KEY)
    window.localStorage.removeItem(orderKey)
  }
})
