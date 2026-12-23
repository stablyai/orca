// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { chatPaneKey } from '../../../../shared/agent-session/view/chat-pane-address'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { useBotSidebarArrangement, type BotHomeWorkersEntry } from './use-bot-sidebar-arrangement'

const group = (id: string, createdAt: number): BotGroup => ({
  id,
  name: id,
  hostId: 'local',
  revision: 1,
  createdAt,
  folder: id,
  folderWorkspaceId: `home-${id}`,
  replyMode: { kind: 'mentions' },
  members: [{ botId: 'idle', sessionId: `room-${id}` }]
})

it("ranks groups in Agent Activity by their home's unread and their room's turns", () => {
  useAppStore.setState({
    botSidebarView: { ...useAppStore.getState().botSidebarView, sortBy: 'smart' }
  })
  // Saved and recency order is the reverse of the expected rank.
  const entries = [
    {
      kind: 'bot' as const,
      id: 'local:idle',
      bot: makeTestBot({ id: 'idle', hostId: 'local', createdAt: 3000 }),
      home: makeFolderWorkspace({ id: 'home-idle' })
    },
    {
      kind: 'group' as const,
      id: 'local:room',
      group: group('room', 2000),
      home: makeFolderWorkspace({ id: 'home-room' })
    },
    {
      kind: 'group' as const,
      id: 'local:unread',
      group: group('unread', 1000),
      home: makeFolderWorkspace({ id: 'home-unread', isUnread: true })
    }
  ]
  const quiet: BotHomeWorkersEntry = { own: 'inactive', workers: [], workerStatuses: [] }
  const { result } = renderHook(() =>
    useBotSidebarArrangement(
      entries,
      entries.map(() => quiet),
      new Set(),
      new Map()
    )
  )
  expect(result.current.map(({ id }) => id)).toEqual(['local:unread', 'local:idle', 'local:room'])

  act(() => {
    useAppStore
      .getState()
      .setAgentStatus(
        chatPaneKey('room-room'),
        { state: 'working', prompt: 'ship it', agentType: 'claude' },
        'Claude'
      )
  })
  expect(result.current.map(({ id }) => id)).toEqual(['local:unread', 'local:room', 'local:idle'])
})

it('ranks Recent by bot chat activity, not a newer workspace stamp', () => {
  useAppStore.setState({
    botSidebarView: { ...useAppStore.getState().botSidebarView, sortBy: 'recent' }
  })
  const day = 24 * 60 * 60 * 1000
  const now = Date.now()
  // The reported case, scaled to days ago: A has the newer home workspace stamp (4d) but the
  // older Home chat activity (5d); B's chat activity (1h) is newer than both.
  const entries = [
    {
      kind: 'bot' as const,
      id: 'local:a',
      bot: makeTestBot({
        id: 'a',
        hostId: 'local',
        chatSessionId: 'chat-a',
        createdAt: now - 30 * day
      }),
      home: makeFolderWorkspace({ id: 'home-a', lastActivityAt: now - 4 * day })
    },
    {
      kind: 'bot' as const,
      id: 'local:b',
      bot: makeTestBot({
        id: 'b',
        hostId: 'local',
        chatSessionId: 'chat-b',
        createdAt: now - 30 * day
      }),
      home: makeFolderWorkspace({ id: 'home-b', lastActivityAt: now - 8 * day })
    }
  ]
  const clock = vi.spyOn(Date, 'now')
  try {
    clock.mockReturnValue(now - 5 * day)
    useAppStore
      .getState()
      .setAgentStatus(
        chatPaneKey('chat-a'),
        { state: 'done', prompt: 'older chat', agentType: 'claude' },
        'Claude'
      )
    clock.mockReturnValue(now - 60 * 60 * 1000)
    useAppStore
      .getState()
      .setAgentStatus(
        chatPaneKey('chat-b'),
        { state: 'done', prompt: 'newer chat', agentType: 'claude' },
        'Claude'
      )
  } finally {
    clock.mockRestore()
  }
  const quiet: BotHomeWorkersEntry = { own: 'inactive', workers: [], workerStatuses: [] }
  const { result } = renderHook(() =>
    useBotSidebarArrangement(
      entries,
      entries.map(() => quiet),
      new Set(),
      new Map()
    )
  )
  expect(result.current.map(({ id }) => id)).toEqual(['local:b', 'local:a'])
})
