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
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { NotificationDispatchRequest } from '../../../../../../shared/notifications/notification-settings-types'
import type { StructuredTab } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import {
  dispatchStructuredPromptAttention,
  dispatchStructuredTurnCompletionAttention
} from './structured-attention-dispatch'
import type { StructuredPromptReads } from './structured-prompt-reads'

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
const deliveredRequests = vi.hoisted((): NotificationDispatchRequest[] => [])
vi.mock('@/attention/agent-attention-notification-delivery', () => ({
  deliverAgentAttentionNotification: (
    args: NotificationDispatchRequest & { worktreeId: string }
  ) => {
    delivered.push(args.worktreeId)
    deliveredRequests.push(args)
  },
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
  stopStandIns()
  publishBots([])
  publishBotGroups([])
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

// #55144: with focus suppression off, a prompt the user is viewing still alerts until marked read.
it('alerts on a viewed prompt only while focus suppression is off, and never once it is marked read', () => {
  const settings = useAppStore.getState().settings
  const promptAt = { epoch: 'e1', sequence: 5 }
  const viewedPast = { sessionId: OPENED, observedCursor: { epoch: 'e1', sequence: 9 } }
  const dispatchViewed = (
    suppressWhenFocused: boolean,
    reads: StructuredPromptReads
  ): NotificationDispatchRequest[] => {
    const defaults = getDefaultSettings('/home/test')
    useAppStore.setState({
      settings: { ...defaults, notifications: { ...defaults.notifications, suppressWhenFocused } }
    })
    deliveredRequests.length = 0
    turn += 1
    dispatchStructuredPromptAttention(
      opened,
      {
        scope,
        sessionId: OPENED,
        promptId: `p${turn}`,
        raisedAt: turn,
        journalCursor: promptAt
      },
      { kind: 'local' },
      () => reads
    )
    return [...deliveredRequests]
  }
  try {
    expect(dispatchViewed(false, { latest: viewedPast }).map((r) => r.viewedPrompt)).toEqual([true])
    expect(dispatchViewed(true, { latest: viewedPast })).toEqual([])
    expect(dispatchViewed(false, { latest: viewedPast, explicit: viewedPast })).toEqual([])
    // A prompt nobody has seen alerts as before, unflagged.
    expect(dispatchViewed(false, {}).map((r) => r.viewedPrompt)).toEqual([undefined])
  } finally {
    useAppStore.setState({ settings })
  }
})
