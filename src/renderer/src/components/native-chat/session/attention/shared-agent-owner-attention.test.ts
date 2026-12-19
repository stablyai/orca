// @vitest-environment happy-dom
// On a shared agent, renderer stand-ins, OS notification dispatch, and Activity Inbox unread count
// exclude other people's chats (from bots.chats.own othersWork) while keeping the owner's own chats,
// legacy unstamped chats, and non-teammate Slack threads loud.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { useBotOwnChats } from '@/lib/bot-own-work'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import {
  readBotBackgroundSessionTabs,
  subscribeBotBackgroundSessionTabs
} from '../../../bots/bot-background-sessions'
import { useActivityUnreadCount } from '../../../activity/events/useActivityUnreadCount'
import { countUnreadFolderRows } from '@/attention/unread/unread-badge-count'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotOthersWork } from '../../../../../../shared/bots/bot-others-work'
import type { AgentSessionExecutionLocation } from '../../../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionStatusSummary } from '../../../../../../shared/agent-session/agent-session-wire'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { StructuredTab } from '../status/structured-agent-session-tabs'
import {
  dispatchStructuredPromptAttention,
  dispatchStructuredTurnCompletionAttention
} from './structured-attention-dispatch'

const HOME = folderWorkspaceKey('shared-home-1')
const TEAMMATE_CHAT = 'teammate-chat-1'
const OWNER_CHAT = 'owner-chat-1'
const SLACK_GUEST_CHAT = 'slack-guest-chat-1'
const LEGACY_CHAT = 'legacy-chat-1'

const host = vi.hoisted(
  (): {
    sessions: Map<string, AgentSessionStatusSummary>
    othersWork: Record<string, BotOthersWork>
  } => ({
    sessions: new Map(),
    othersWork: {}
  })
)

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string) => {
    if (method === 'bots.groups.list') {
      return { groups: [] }
    }
    if (method === 'bots.chats.own') {
      return { chats: {}, othersWork: host.othersWork }
    }
    throw new Error(`unexpected ${method}`)
  }
}))
vi.mock('@/runtime/native-chat/status/structured-agent-session-status-feed', async (actual) => ({
  ...(await actual<object>()),
  getStructuredAgentSessionStatusFeed: () => ({
    getSnapshot: () => host.sessions,
    getNamingSnapshot: () => new Map(),
    subscribe: () => () => {}
  })
}))
const delivered = vi.hoisted((): string[] => [])
vi.mock('@/attention/agent-attention-notification-delivery', () => ({
  deliverAgentAttentionNotification: (args: { paneKey?: string; worktreeId: string }) => {
    delivered.push(args.paneKey ?? args.worktreeId)
  },
  readAgentAttentionNotificationSound: () => undefined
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

const SCOPE: AgentSessionExecutionLocation = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: HOME,
  workspaceKind: 'folder'
}

const session = (sessionId: string): AgentSessionStatusSummary => ({
  sessionId,
  agent: 'codex',
  workspaceId: HOME,
  status: 'idle',
  latestPrompt: '',
  updatedAt: 10
})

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

const fakeTab = (sessionId: string): StructuredTab => ({
  id: `structured-${sessionId}`,
  entityId: sessionId,
  groupId: `structured-${sessionId}`,
  worktreeId: HOME,
  executionHostId: 'local',
  contentType: 'agent-session',
  agentSessionAgent: 'codex',
  label: '',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 0
})

let stopStandIns = () => {}
const originalUpdateFolder = useAppStore.getState().updateFolderWorkspace

beforeEach(() => {
  delivered.length = 0
  host.sessions = new Map(
    [TEAMMATE_CHAT, OWNER_CHAT, SLACK_GUEST_CHAT, LEGACY_CHAT].map((id) => [id, session(id)])
  )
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
    unifiedTabsByWorktree: {},
    folderWorkspaces: [makeFolderWorkspace({ id: BOT.folderWorkspaceId })],
    acknowledgedAgentsByPaneKey: {},
    activityClearedAtByPaneKey: {},
    unreadAgentCompletionPanes: {},
    workspaceUnreadRaisedByMarkers: {},
    agentStatusByPaneKey: acceptedAgentStatuses([]),
    updateFolderWorkspace: async () => true
  })
  publishBots([BOT])
  stopStandIns = subscribeBotBackgroundSessionTabs(() => {})
})

afterEach(() => {
  stopStandIns()
  publishBots([])
  publishBotGroups([])
  useAppStore.setState({
    updateFolderWorkspace: originalUpdateFolder,
    folderWorkspaces: [],
    unifiedTabsByWorktree: {},
    agentStatusByPaneKey: acceptedAgentStatuses([])
  })
})

it('excludes teammate chats from stand-ins, OS notification dispatch, and Activity Inbox unread while keeping owner, legacy, and Slack guest chats', async () => {
  const ownWorkHook = renderHook(() => useBotOwnChats(BOT))
  const unreadHook = renderHook(() => useActivityUnreadCount())
  await act(async () => {})

  // Stand-ins drop teammate chats once othersWork loads, keeping owner, legacy, and Slack guest chats.
  const standInIds = readBotBackgroundSessionTabs().map((tab) => tab.entityId)
  expect(standInIds).not.toContain(TEAMMATE_CHAT)
  expect(standInIds).toEqual(expect.arrayContaining([OWNER_CHAT, SLACK_GUEST_CHAT, LEGACY_CHAT]))

  // Attention dispatch ignores teammate chat completions & prompts even if a tab exists for it,
  // leaving OS notifications and Dock unread count unchanged.
  const dockCount = () =>
    countUnreadFolderRows({
      folders: useAppStore.getState().folderWorkspaces,
      projectGroups: [
        {
          id: 'group-bots',
          name: 'Bots',
          parentPath: null,
          parentGroupId: null,
          createdFrom: 'manual',
          tabOrder: 0,
          isCollapsed: false,
          color: null,
          createdAt: 0,
          updatedAt: 0
        }
      ],
      visibleHostIds: new Set([LOCAL_EXECUTION_HOST_ID]),
      defaultHostId: LOCAL_EXECUTION_HOST_ID,
      hiddenOtherDevicePairings: null
    })
  useAppStore.setState({
    folderWorkspaces: [
      makeFolderWorkspace({ id: BOT.folderWorkspaceId, projectGroupId: 'group-bots' })
    ]
  })
  dispatchStructuredTurnCompletionAttention(
    fakeTab(TEAMMATE_CHAT),
    { scope: SCOPE, sessionId: TEAMMATE_CHAT, turnId: 't1', outcome: 'success', completedAt: 10 },
    { kind: 'local' }
  )
  dispatchStructuredPromptAttention(
    fakeTab(TEAMMATE_CHAT),
    { scope: SCOPE, sessionId: TEAMMATE_CHAT, promptId: 'p1', raisedAt: 11 },
    { kind: 'local' }
  )
  expect(delivered).toEqual([])
  expect(dockCount()).toBe(0)

  // Owner chat and non-teammate Slack thread still dispatch OS notifications and raise Dock unread.
  for (const sessionId of [OWNER_CHAT, SLACK_GUEST_CHAT, LEGACY_CHAT]) {
    dispatchStructuredTurnCompletionAttention(
      fakeTab(sessionId),
      { scope: SCOPE, sessionId, turnId: `t-${sessionId}`, outcome: 'success', completedAt: 12 },
      { kind: 'local' }
    )
  }
  expect(delivered).toEqual([
    chatPaneKey(OWNER_CHAT),
    chatPaneKey(SLACK_GUEST_CHAT),
    chatPaneKey(LEGACY_CHAT)
  ])
  expect(dockCount()).toBe(1)

  // Activity Inbox unread count ignores teammate pane (even when tabbed) and counts owner + Slack guest + legacy panes.
  act(() => {
    useAppStore.setState((s) => ({
      unifiedTabsByWorktree: {
        [HOME]: [TEAMMATE_CHAT, OWNER_CHAT, SLACK_GUEST_CHAT, LEGACY_CHAT].map((id) =>
          makeStructuredChatTab({
            id: structuredAgentSessionTabId(id),
            entityId: id,
            worktreeId: HOME
          })
        )
      },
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

  ownWorkHook.unmount()
  unreadHook.unmount()
})
