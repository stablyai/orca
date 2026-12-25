// @vitest-environment happy-dom
// On a shared agent, Activity Inbox unread count excludes other people's chats (from bots.chats.own
// othersWork) while keeping the owner's own chats, legacy unstamped chats, and non-teammate Slack threads.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { useActivityUnreadCount } from '../../../activity/events/useActivityUnreadCount'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotOthersWork } from '../../../../../../shared/bots/sharing/bot-others-work'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'

const HOME = folderWorkspaceKey('shared-home-1')
const TEAMMATE_CHAT = 'teammate-chat-1'
const OWNER_CHAT = 'owner-chat-1'
const SLACK_GUEST_CHAT = 'slack-guest-chat-1'
const LEGACY_CHAT = 'legacy-chat-1'

const host = vi.hoisted((): { othersWork: Record<string, BotOthersWork> } => ({
  othersWork: {}
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string) => {
    if (method === 'bots.chats.own') {
      return { chats: {}, othersWork: host.othersWork }
    }
    throw new Error(`unexpected ${method}`)
  }
}))

const BOT: Bot = {
  id: 'bot-shared-1',
  name: 'Shared Agent',
  hostId: 'local',
  folder: 'shared-home-1',
  folderWorkspaceId: 'shared-home-1',
  agent: 'codex',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: OWNER_CHAT,
  createdAt: 0,
  updatedAt: 0
}

const statusEntry = (sessionId: string, state: AgentStatusEntry['state']): AgentStatusEntry => ({
  agentType: 'codex',
  state,
  prompt: '',
  paneKey: chatPaneKey(sessionId),
  tabId: structuredAgentSessionTabId(sessionId),
  worktreeId: HOME,
  updatedAt: 100,
  stateStartedAt: 100,
  stateHistory: []
})

beforeEach(() => {
  host.othersWork = {
    [BOT.id]: {
      chatIds: [TEAMMATE_CHAT],
      paneKeys: [chatPaneKey(TEAMMATE_CHAT)],
      dispatchIds: [],
      workspaces: [],
      automationIds: []
    }
  }
  useAppStore.setState({
    activeWorktreeId: 'repo::/elsewhere',
    unifiedTabsByWorktree: {
      [HOME]: [TEAMMATE_CHAT, OWNER_CHAT, SLACK_GUEST_CHAT, LEGACY_CHAT].map((id) =>
        makeStructuredChatTab({
          id: structuredAgentSessionTabId(id),
          entityId: id,
          worktreeId: HOME
        })
      )
    },
    folderWorkspaces: [makeFolderWorkspace({ id: BOT.folderWorkspaceId })],
    acknowledgedAgentsByPaneKey: {},
    activityClearedAtByPaneKey: {},
    agentStatusByPaneKey: acceptedAgentStatuses([])
  })
  publishBots([BOT])
})

afterEach(() => {
  publishBots([])
  useAppStore.setState({
    folderWorkspaces: [],
    unifiedTabsByWorktree: {},
    agentStatusByPaneKey: acceptedAgentStatuses([])
  })
})

it('excludes teammate chats from Activity Inbox unread count while keeping owner, legacy, and Slack guest chats', async () => {
  const unreadHook = renderHook(() => useActivityUnreadCount())
  await act(async () => {})

  act(() => {
    useAppStore.setState((s) => ({
      agentStatusEpoch: s.agentStatusEpoch + 1,
      agentStatusByPaneKey: acceptedAgentStatuses([
        [chatPaneKey(TEAMMATE_CHAT), statusEntry(TEAMMATE_CHAT, 'blocked')]
      ])
    }))
  })
  expect(unreadHook.result.current).toBe(0)

  act(() => {
    useAppStore.setState((s) => ({
      agentStatusEpoch: s.agentStatusEpoch + 1,
      agentStatusByPaneKey: acceptedAgentStatuses([
        [chatPaneKey(TEAMMATE_CHAT), statusEntry(TEAMMATE_CHAT, 'done')],
        [chatPaneKey(OWNER_CHAT), statusEntry(OWNER_CHAT, 'done')],
        [chatPaneKey(SLACK_GUEST_CHAT), statusEntry(SLACK_GUEST_CHAT, 'blocked')],
        [chatPaneKey(LEGACY_CHAT), statusEntry(LEGACY_CHAT, 'done')]
      ])
    }))
  })
  expect(unreadHook.result.current).toBe(3)

  unreadHook.unmount()
})
