// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '@/components/native-chat/pane/ownership/native-chat-view-memory'
import { useNativeChatFork } from './use-native-chat-fork'
import type { NativeChatForkOutcome } from '@/components/native-chat/messages/actions/native-chat-fork-launch'

const mocks = vi.hoisted(() => ({
  launch: vi.fn(),
  placement: vi.fn(),
  surface: vi.fn(),
  agent: vi.fn(),
  capability: vi.fn()
}))

vi.mock('@/components/native-chat/messages/actions/native-chat-fork-launch', () => ({
  launchNativeChatFork: mocks.launch,
  nativeChatForkSurfaceAddress: mocks.surface
}))
vi.mock('@/components/native-chat/messages/actions/native-chat-side-chat-placement', () => ({
  beginNativeChatSideChatPlacement: mocks.placement
}))
vi.mock('@/runtime/native-chat/agent-catalogs/use-host-structured-agent', () => ({
  useHostStructuredAgent: mocks.agent
}))
vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapabilityState: mocks.capability
}))

const TAB = { tabId: 'room-tab', worktreeId: 'room-workspace' }
const ROOM_SURFACE = {
  worktreeId: TAB.worktreeId,
  targetGroupId: 'room-group',
  precedingTabIds: [TAB.tabId]
}
const NO_ITEMS: [] = []
const journalItem = (
  itemId: string,
  sequence: number,
  role: 'user' | 'assistant'
): AgentJournalRenderItem => ({
  itemId,
  revision: 1,
  sequence,
  observedAt: sequence,
  body: { kind: 'message', role, blocks: [{ type: 'text', text: itemId }] }
})
const FIRST_TURN = [journalItem('prompt-a', 1, 'user'), journalItem('reply-a', 2, 'assistant')]
const NEXT_TURN = [...FIRST_TURN, journalItem('prompt-b', 3, 'user')]

const inRoom = ({ children }: { children: ReactNode }) =>
  createElement(NativeChatViewTabContext, { value: TAB }, children)

beforeEach(() => {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      [TAB.worktreeId]: [
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: view memory reads only the tab's id.
        { id: TAB.tabId } as Tab
      ]
    }
  })
  mocks.capability.mockReturnValue('supported')
  mocks.agent.mockReturnValue({
    agent: 'claude',
    capabilities: {
      rewind: false,
      compact: true,
      threadGoal: false,
      contextUsage: false,
      imagePrompts: false,
      fork: 'checkpoint',
      steering: 'queue',
      approvalEnforcement: 'provider'
    }
  })
  mocks.surface.mockReturnValue(ROOM_SURFACE)
  mocks.placement.mockReturnValue({ settle: vi.fn() })
})

afterEach(() => {
  cleanup()
  releaseNativeChatViewTabs([TAB.tabId])
  vi.resetAllMocks()
})

it('drops an earlier reply from tip-only eligibility once the next turn starts', () => {
  const view = renderHook(
    ({ items }: { items: readonly AgentJournalRenderItem[] }) =>
      useNativeChatFork({
        sessionId: 'member-a',
        tabId: TAB.tabId,
        agent: 'claude',
        target: { kind: 'local' },
        worktreeId: 'bot-a-workspace',
        items,
        epoch: null,
        contextFloor: undefined,
        sessionForkSupport: 'supported'
      }),
    { initialProps: { items: FIRST_TURN } }
  )
  expect([...(view.result.current?.latestTurnForkableItemIds ?? [])]).toEqual(['reply-a'])

  view.rerender({ items: NEXT_TURN })
  expect([...(view.result.current?.latestTurnForkableItemIds ?? [])]).toEqual([])
})

it('opens two room members beside the group without sharing another bot’s pending fork', async () => {
  const launched = Promise.withResolvers<NativeChatForkOutcome>()
  mocks.launch.mockImplementation(() => launched.promise)
  const input = {
    tabId: TAB.tabId,
    agent: 'claude' as const,
    target: { kind: 'local' as const },
    items: NO_ITEMS,
    epoch: null,
    contextFloor: undefined,
    sessionForkSupport: 'supported' as const
  }
  const view = renderHook(
    () => ({
      first: useNativeChatFork({
        ...input,
        sessionId: 'member-a',
        worktreeId: 'bot-a-workspace',
        surface: TAB,
        pendingKey: 'bot-group-side-chat:member-a'
      }),
      second: useNativeChatFork({
        ...input,
        sessionId: 'member-b',
        worktreeId: 'bot-b-workspace',
        surface: TAB,
        pendingKey: 'bot-group-side-chat:member-b'
      })
    }),
    { wrapper: inRoom }
  )

  await act(async () => {
    const first = view.result.current.first?.request('reply-a', {})
    const second = view.result.current.second?.request('reply-b', {})
    expect(mocks.launch).toHaveBeenCalledTimes(2)
    launched.resolve({ chat: { sessionId: 'fork', executionHostId: 'local' } })
    await Promise.all([first, second])
  })

  expect(mocks.surface).toHaveBeenCalledTimes(2)
  expect(mocks.surface).toHaveBeenNthCalledWith(1, TAB.worktreeId, TAB.tabId)
  expect(mocks.surface).toHaveBeenNthCalledWith(2, TAB.worktreeId, TAB.tabId)
  expect(mocks.placement).toHaveBeenCalledTimes(2)
  expect(mocks.placement).toHaveBeenNthCalledWith(1, TAB.worktreeId, TAB.tabId)
  expect(mocks.placement).toHaveBeenNthCalledWith(2, TAB.worktreeId, TAB.tabId)
  expect(mocks.launch).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      worktreeId: 'bot-a-workspace',
      forkFrom: { sessionId: 'member-a', throughItemId: 'reply-a' },
      surfaceAddress: ROOM_SURFACE,
      side: {}
    })
  )
  expect(mocks.launch).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      worktreeId: 'bot-b-workspace',
      forkFrom: { sessionId: 'member-b', throughItemId: 'reply-b' },
      surfaceAddress: ROOM_SURFACE,
      side: {}
    })
  )
})
