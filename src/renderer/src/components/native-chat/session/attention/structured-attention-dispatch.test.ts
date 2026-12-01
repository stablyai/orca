// @vitest-environment happy-dom
// A bot's sidebar headline is bold while its home's workspace flag is up. A tabless thread that
// settles is delivered but leaves the flag down: no tab can read it.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { useBotOwnChats } from '@/lib/bot-own-chats'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import {
  readBotBackgroundSessionTabs,
  subscribeBotBackgroundSessionTabs
} from '../../../bots/bot-background-sessions'
import type { Bot } from '../../../../../../shared/bot-types'
import type { AgentSessionExecutionLocation } from '../../../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionStatusSummary } from '../../../../../../shared/agent-session/agent-session-wire'
import type { BotRowLineChat } from '../../../../../../shared/bots/bot-row-line'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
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

// The bot host: its sessions, the person's side chats with each bot, and whether it answers.
const host = vi.hoisted(() => ({
  sessions: new Map<string, AgentSessionStatusSummary>(),
  ownChats: {} as Record<string, BotRowLineChat[]>,
  unavailable: false
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string) => {
    if (method === 'bots.groups.list') {
      return { groups: [] }
    }
    if (method === 'bots.chats.own' && !host.unavailable) {
      return { chats: host.ownChats }
    }
    throw new Error(`host unavailable for ${method}`)
  }
}))
vi.mock('@/runtime/native-chat/status/structured-agent-session-status-feed', async (actual) => ({
  ...(await actual<object>()),
  getStructuredAgentSessionStatusFeed: () => ({
    getSnapshot: () => host.sessions,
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

// What the host persisted for the bot's home row.
let persisted: Record<string, boolean | undefined> = {}
let stopStandIns: () => void = () => {}

beforeEach(() => {
  host.sessions = new Map(
    [HOME_CHAT, THREAD, SIDE_CHAT, MEMBER, OPENED].map((id) => [id, session(id)] as const)
  )
  host.ownChats = { [bot.id]: [{ paneKey: chatPaneKey(SIDE_CHAT), title: 'Side chat' }] }
  host.unavailable = false
  persisted = {}
  // The bot's home is off screen; one thread was opened in a tab there.
  useAppStore.setState({
    activeWorktreeId: 'repo::/elsewhere',
    unifiedTabsByWorktree: { [HOME]: [opened] },
    folderWorkspaces: [makeFolderWorkspace({ id: 'bot-home' })],
    updateFolderWorkspace: async (id, updates) => {
      persisted[id] = updates.isUnread
      return true
    }
  })
  publishBots([bot])
  stopStandIns = subscribeBotBackgroundSessionTabs(() => {})
})
afterEach(() => stopStandIns())

/** The flag the bot's headline reads, which the host keeps too. */
function homeFlag(): boolean {
  const row = useAppStore
    .getState()
    .folderWorkspaces.find((workspace) => workspace.id === 'bot-home')
  expect(persisted['bot-home'] ?? false).toBe(row?.isUnread)
  return row?.isUnread ?? false
}

let turn = 0
const scope: AgentSessionExecutionLocation = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: HOME,
  workspaceKind: 'folder'
}

/** Whether the turn left the bot's headline bold; it must be delivered either way. */
function boldsHeadline(
  tab: StructuredTab,
  edge: { prompt: true } | { awaitingUser?: true; outcome?: 'success' | 'failure' } = {}
): boolean {
  useAppStore.setState((s) => ({
    unreadAgentCompletionPanes: {},
    workspaceUnreadRaisedByMarkers: {},
    folderWorkspaces: s.folderWorkspaces.map((workspace) => ({ ...workspace, isUnread: false }))
  }))
  persisted = {}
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
  expect(delivered).toEqual([HOME])
  return homeFlag()
}

it("a bot's tabless thread that settles leaves its headline plain; anything else, or unknown ownership, bolds it", async () => {
  // The sidebar row reads which chats are the person's; until its host answers, every chat is theirs.
  const row = renderHook(() => useBotOwnChats(bot))
  expect(boldsHeadline(standIn(THREAD))).toBe(true)
  await act(async () => {})

  expect(boldsHeadline(standIn(THREAD))).toBe(false)
  expect(boldsHeadline(standIn(THREAD), { outcome: 'failure' })).toBe(false)
  // Waiting on the person.
  expect(boldsHeadline(standIn(THREAD), { prompt: true })).toBe(true)
  expect(boldsHeadline(standIn(THREAD), { awaitingUser: true })).toBe(true)
  expect(boldsHeadline(standIn(THREAD), { awaitingUser: true, outcome: 'failure' })).toBe(true)
  // A group member's reply, the person's own chats, and a thread someone opened in a tab.
  expect(boldsHeadline(standIn(MEMBER))).toBe(true)
  expect(boldsHeadline(standIn(HOME_CHAT))).toBe(true)
  expect(boldsHeadline(standIn(SIDE_CHAT))).toBe(true)
  expect(boldsHeadline(opened)).toBe(true)

  // The host became unavailable: the thread may be a chat of the person's it no longer reports.
  host.unavailable = true
  await act(async () => emitBotsChangedWindowEvent('local'))
  expect(boldsHeadline(standIn(THREAD))).toBe(true)
  host.unavailable = false
  await act(async () => emitBotsChangedWindowEvent('local'))
  expect(boldsHeadline(standIn(THREAD))).toBe(false)

  // Nothing reads the host's chats any more, so its changes go unheard.
  row.unmount()
  expect(boldsHeadline(standIn(THREAD))).toBe(true)
})

it("opening the bot's home reads a flag left from before, unless an opened tab's unread holds it", () => {
  useAppStore.setState({ activeWorktreeId: HOME, activeWorkspaceExecutionHostId: 'local' })
  const arriveWith = (unreadChats: string[]): boolean => {
    useAppStore.setState({
      unreadAgentCompletionPanes: Object.fromEntries(
        unreadChats.map((sessionId) => [chatPaneKey(sessionId), 'agent-completion' as const])
      ),
      workspaceUnreadRaisedByMarkers: {},
      folderWorkspaces: [makeFolderWorkspace({ id: 'bot-home', isUnread: true })]
    })
    persisted = { 'bot-home': true }
    useAppStore
      .getState()
      .readOnScreenAttention(
        { workspaceIds: [HOME], targets: [] },
        { screenArrived: true, markersRead: false }
      )
    return homeFlag()
  }
  // A flag an older build raised for a tabless thread, persisted across a restart or still marked.
  expect(arriveWith([])).toBe(false)
  expect(arriveWith([THREAD])).toBe(false)
  // News on a tab still unread there keeps it.
  expect(arriveWith([OPENED])).toBe(true)
})
