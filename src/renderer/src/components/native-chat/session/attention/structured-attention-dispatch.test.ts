// @vitest-environment happy-dom
// A bot's sidebar headline is bold while its home's workspace flag is up. A tabless thread that
// settles is delivered but leaves the flag down: no tab can read it.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { useBotOwnChats } from '@/lib/bot-own-work'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import {
  readBotBackgroundSessionTabs,
  subscribeBotBackgroundSessionTabs
} from '../../../bots/bot-background-sessions'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../../shared/bots/bot-group-record-schema'
import type { AgentSessionExecutionLocation } from '../../../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionStatusSummary } from '../../../../../../shared/agent-session/agent-session-wire'
import type { BotRowLineChat } from '../../../../../../shared/bots/bot-row-line'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getDefaultNotificationSettings } from '../../../../../../shared/notifications/notification-settings-defaults'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { resetDeferredTabCompletionsForTest } from '@/attention/tab-deferred-completion-queue'
import type { StructuredTab } from '../status/structured-agent-session-tabs'
import {
  dispatchStructuredPromptAttention,
  dispatchStructuredTurnCompletionAttention
} from './structured-attention-dispatch'

const HOME = folderWorkspaceKey('bot-home')
const HOME_CHAT = 'home-chat-session'
const THREAD = 'slack-thread-session'
const SIDE_CHAT = 'own-side-chat-session'
const MEMBER = 'bot-group-member-1'
const OPENED = 'opened-thread-session'
const CREW_HOME = folderWorkspaceKey('crew-home')

// The bot host: its groups, its sessions, the person's side chats with each bot, and whether its
// session records are open (until they are, it refuses to say which chats are whose).
type BotHost = {
  groups: BotGroup[]
  sessions: Map<string, AgentSessionStatusSummary>
  ownChats: Record<string, BotRowLineChat[]>
  recordsOpen: boolean
}
const host = vi.hoisted((): BotHost => ({
  groups: [],
  sessions: new Map(),
  ownChats: {},
  recordsOpen: true
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string) => {
    if (method === 'bots.groups.list') {
      return { groups: host.groups }
    }
    if (method === 'bots.chats.own') {
      if (!host.recordsOpen) {
        throw new Error('runtime_unavailable')
      }
      return { chats: host.ownChats }
    }
    throw new Error(`no ${method} on this host`)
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
// Delivery is the OS notification IPC.
const delivered = vi.hoisted((): string[] => [])
vi.mock('@/attention/agent-attention-notification-delivery', () => ({
  deliverAgentAttentionNotification: (args: { worktreeId: string }) =>
    delivered.push(args.worktreeId),
  readAgentAttentionNotificationSound: () => undefined
}))

const bot: Bot = {
  id: 'bot',
  name: 'Bot',
  hostId: 'local',
  folder: 'bot-home',
  folderWorkspaceId: 'bot-home',
  agent: 'codex',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: HOME_CHAT,
  createdAt: 1,
  updatedAt: 1
}

const session = (sessionId: string): AgentSessionStatusSummary => ({
  sessionId,
  workspaceId: HOME,
  agent: 'codex',
  status: null,
  latestPrompt: '',
  updatedAt: 1
})

// The bot is in a group whose room lives in the group's own home.
const crew: BotGroup = {
  id: 'crew',
  name: 'Crew',
  hostId: 'local',
  revision: 1,
  createdAt: 1,
  folder: 'crew-home',
  folderWorkspaceId: 'crew-home',
  replyMode: { kind: 'mentions' },
  members: [{ botId: bot.id, sessionId: MEMBER }]
}

const opened: StructuredTab = {
  ...makeStructuredChatTab({ id: 'tab-opened', worktreeId: HOME, entityId: OPENED }),
  contentType: 'agent-session'
}
/** The tab a session stands in as while it has none, as the host's session list projects it. */
function standIn(sessionId: string): StructuredTab {
  const tab = readBotBackgroundSessionTabs().find((candidate) => candidate.entityId === sessionId)
  expect(tab).toBeDefined()
  return tab!
}

// The flag each home row's update asked its host to write (a stub, not a round trip).
let written: Record<string, boolean | undefined> = {}
let stopStandIns: () => void = () => {}
const { updateFolderWorkspace } = useAppStore.getState()

beforeEach(() => {
  host.groups = [crew]
  host.sessions = new Map(
    [HOME_CHAT, THREAD, SIDE_CHAT, MEMBER, OPENED].map((id) => [id, session(id)] as const)
  )
  host.ownChats = { [bot.id]: [{ paneKey: chatPaneKey(SIDE_CHAT), title: 'Side chat' }] }
  host.recordsOpen = true
  written = {}
  // The homes are off screen; one thread was opened in a tab in the bot's.
  useAppStore.setState({
    activeWorktreeId: 'repo::/elsewhere',
    unifiedTabsByWorktree: { [HOME]: [opened] },
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'bot-home' }),
      makeFolderWorkspace({ id: 'crew-home' })
    ],
    updateFolderWorkspace: async (id, updates) => {
      written[id] = updates.isUnread
      return true
    }
  })
  publishBots([bot])
  stopStandIns = subscribeBotBackgroundSessionTabs(() => {})
})
afterEach(() => {
  resetDeferredTabCompletionsForTest()
  stopStandIns()
  publishBots([])
  publishBotGroups([])
  useAppStore.getState().removeAgentStatus(chatPaneKey(OPENED))
  useAppStore.getState().removeAgentStatus(chatPaneKey('worker-child'))
  useAppStore.setState({ updateFolderWorkspace, folderWorkspaces: [], unifiedTabsByWorktree: {} })
})

/** The flag a home's sidebar headline reads, as written to its host too. */
function homeFlag(workspaceId: string): boolean {
  const row = useAppStore
    .getState()
    .folderWorkspaces.find((workspace) => folderWorkspaceKey(workspace.id) === workspaceId)
  expect(row).toBeDefined()
  expect(written[row!.id] ?? false).toBe(row!.isUnread)
  return row!.isUnread
}

let turn = 0
const scope: AgentSessionExecutionLocation = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: HOME,
  workspaceKind: 'folder'
}

/** Whether the turn left its home's headline bold; it must be delivered either way. */
function boldsHeadline(
  tab: StructuredTab,
  edge: { prompt: true } | { awaitingUser?: true; outcome?: 'success' | 'failure' } = {}
): boolean {
  useAppStore.setState((s) => ({
    unreadAgentCompletionPanes: {},
    workspaceUnreadRaisedByMarkers: {},
    folderWorkspaces: s.folderWorkspaces.map((workspace) => ({ ...workspace, isUnread: false }))
  }))
  written = {}
  delivered.length = 0
  turn += 1
  if ('prompt' in edge) {
    dispatchStructuredPromptAttention(
      tab,
      { scope, sessionId: tab.entityId, promptId: `p${turn}`, raisedAt: turn },
      { kind: 'local' }
    )
  } else {
    dispatchStructuredTurnCompletionAttention(
      tab,
      {
        scope,
        sessionId: tab.entityId,
        turnId: `t${turn}`,
        outcome: edge.outcome ?? 'success',
        completedAt: turn,
        awaitingUser: edge.awaitingUser
      },
      { kind: 'local' }
    )
  }
  expect(delivered).toEqual([tab.worktreeId])
  return homeFlag(tab.worktreeId)
}

it("a bot's tabless thread that settles leaves its headline plain; anything else, or unknown ownership, bolds it", async () => {
  // The sidebar row reads which chats are the person's; until its host answers, every chat is theirs.
  const row = renderHook(() => useBotOwnChats(bot))
  expect(boldsHeadline(standIn(THREAD))).toBe(true)
  await act(async () => {})

  expect(standIn(MEMBER).worktreeId).toBe(CREW_HOME)
  expect(boldsHeadline(standIn(THREAD))).toBe(false)
  expect(boldsHeadline(standIn(THREAD), { outcome: 'failure' })).toBe(false)
  // Waiting on the person.
  expect(boldsHeadline(standIn(THREAD), { prompt: true })).toBe(true)
  expect(boldsHeadline(standIn(THREAD), { awaitingUser: true })).toBe(true)
  expect(boldsHeadline(standIn(THREAD), { awaitingUser: true, outcome: 'failure' })).toBe(true)
  // A group member's reply in its room, the person's own chats, and a thread opened in a tab.
  expect(boldsHeadline(standIn(MEMBER))).toBe(true)
  expect(boldsHeadline(standIn(HOME_CHAT))).toBe(true)
  expect(boldsHeadline(standIn(SIDE_CHAT))).toBe(true)
  expect(boldsHeadline(opened)).toBe(true)

  // The host's session records closed: it can't say, so the thread may be a chat of the person's.
  host.recordsOpen = false
  await act(async () => emitBotsChangedWindowEvent('local'))
  expect(boldsHeadline(standIn(THREAD))).toBe(true)
  host.recordsOpen = true
  await act(async () => emitBotsChangedWindowEvent('local'))
  expect(boldsHeadline(standIn(THREAD))).toBe(false)

  // Nothing reads the host's chats any more, so its changes go unheard.
  row.unmount()
  expect(boldsHeadline(standIn(THREAD))).toBe(true)
})

it('preserves deferred chat completions across awaitingUser alerts and drops stale retries once a newer turn starts', () => {
  const baseSettings = useAppStore.getState().settings ?? getDefaultSettings('/tmp')
  useAppStore.setState({
    settings: {
      ...baseSettings,
      notifications: {
        ...getDefaultNotificationSettings(),
        ...baseSettings.notifications,
        notifyOnlyWhenTabAgentsDone: true
      }
    }
  })

  const parentPaneKey = chatPaneKey(OPENED)
  const childPaneKey = chatPaneKey('worker-child')
  const now = Date.now()
  useAppStore
    .getState()
    .setAgentStatus(
      parentPaneKey,
      { agentType: 'codex', prompt: '', state: 'done' },
      undefined,
      undefined,
      { worktreeId: HOME }
    )
  useAppStore.getState().setAgentStatus(
    childPaneKey,
    {
      agentType: 'codex',
      prompt: '',
      state: 'working',
      orchestration: {
        taskId: 't-child',
        dispatchId: 'd-child',
        parentPaneKey,
        dispatchStatus: 'dispatched'
      }
    },
    undefined,
    undefined,
    { worktreeId: 'repo::/worker' }
  )

  delivered.length = 0
  // Ordinary completion is deferred while the orchestrated child worker runs.
  dispatchStructuredTurnCompletionAttention(
    opened,
    { scope, sessionId: OPENED, turnId: 'turn-1', outcome: 'success', completedAt: now - 1_000 },
    { kind: 'local' }
  )
  expect(delivered).toEqual([])

  // A completion-shaped needs-input alert fires immediately without clearing the deferred completion.
  dispatchStructuredTurnCompletionAttention(
    opened,
    {
      scope,
      sessionId: OPENED,
      turnId: 'turn-1-ask',
      outcome: 'success',
      awaitingUser: true,
      completedAt: now - 500
    },
    { kind: 'local' }
  )
  expect(delivered).toEqual([HOME])

  // Child worker settles -> deferred completion replays and delivers.
  delivered.length = 0
  useAppStore.getState().setAgentStatus(
    childPaneKey,
    {
      agentType: 'codex',
      prompt: '',
      state: 'done',
      orchestration: {
        taskId: 't-child',
        dispatchId: 'd-child',
        parentPaneKey,
        dispatchStatus: 'completed'
      }
    },
    undefined,
    undefined,
    { worktreeId: 'repo::/worker' }
  )
  expect(delivered).toEqual([HOME])

  // Defer another completion, start a newer working turn on the same pane, then settle the child:
  // the stale retry must NOT deliver while the newer turn is working.
  useAppStore.getState().setAgentStatus(
    childPaneKey,
    {
      agentType: 'codex',
      prompt: '',
      state: 'working',
      orchestration: {
        taskId: 't-child-2',
        dispatchId: 'd-child-2',
        parentPaneKey,
        dispatchStatus: 'dispatched'
      }
    },
    undefined,
    undefined,
    { worktreeId: 'repo::/worker' }
  )
  delivered.length = 0
  dispatchStructuredTurnCompletionAttention(
    opened,
    { scope, sessionId: OPENED, turnId: 'turn-2', outcome: 'success', completedAt: now + 200 },
    { kind: 'local' }
  )
  expect(delivered).toEqual([])

  useAppStore
    .getState()
    .setAgentStatus(
      parentPaneKey,
      { agentType: 'codex', prompt: '', state: 'working' },
      undefined,
      undefined,
      { worktreeId: HOME }
    )
  useAppStore.getState().setAgentStatus(
    childPaneKey,
    {
      agentType: 'codex',
      prompt: '',
      state: 'done',
      orchestration: {
        taskId: 't-child-2',
        dispatchId: 'd-child-2',
        parentPaneKey,
        dispatchStatus: 'completed'
      }
    },
    undefined,
    undefined,
    { worktreeId: 'repo::/worker' }
  )
  expect(delivered).toEqual([])
})
