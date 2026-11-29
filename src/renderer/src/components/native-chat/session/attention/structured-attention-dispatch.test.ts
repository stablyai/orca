// A bot's tabless thread that settles is delivered but leaves no unread: no tab can read it.
import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import type { Bot } from '../../../../../../shared/bot-types'
import type { AgentSessionExecutionLocation } from '../../../../../../shared/agent-session/lifecycle/agent-session-record'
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

const tabFor = (sessionId: string): StructuredTab => ({
  ...makeStructuredChatTab({ id: `tab-${sessionId}`, worktreeId: HOME, entityId: sessionId }),
  contentType: 'agent-session'
})
const thread = tabFor('slack-thread-session')
const sideChat = tabFor('own-side-chat-session')
const homeChat = tabFor(HOME_CHAT)
const member = tabFor('bot-group-member-1')
const opened = tabFor('opened-thread-session')

// The host's tabless bot sessions and the person's side chats are read from the host.
const host = vi.hoisted(
  (): { standIns: readonly StructuredTab[]; ownChats: readonly BotRowLineChat[] | undefined } => ({
    standIns: [],
    ownChats: undefined
  })
)
vi.mock('../../../bots/bot-background-sessions', () => ({
  readBotBackgroundSessionTabs: () => host.standIns
}))
vi.mock('@/lib/bot-own-chats', () => ({ readBotOwnChats: () => host.ownChats }))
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

beforeEach(() => {
  publishBots([bot])
  host.standIns = [thread, sideChat, homeChat, member]
  host.ownChats = [{ paneKey: chatPaneKey(sideChat.entityId), title: 'Side chat' }]
  // The bot's home is off screen; one thread was opened in a tab there.
  useAppStore.setState({
    activeWorktreeId: 'repo::/elsewhere',
    unifiedTabsByWorktree: { [HOME]: [opened] }
  })
})

let turn = 0
const scope: AgentSessionExecutionLocation = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: HOME,
  workspaceKind: 'folder'
}

/** Whether the turn left an unread on the bot's home; it must be delivered either way. */
function leavesUnread(
  tab: StructuredTab,
  edge: { prompt: true } | { awaitingUser?: true; outcome?: 'success' | 'failure' } = {}
): boolean {
  useAppStore.setState({ unreadAgentCompletionPanes: {} })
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
  return useAppStore.getState().unreadAgentCompletionPanes[chatPaneKey(tab.entityId)] !== undefined
}

it("a bot's tabless thread that settles is delivered but leaves its home read; anything else keeps today's unread", () => {
  expect(leavesUnread(thread)).toBe(false)
  expect(leavesUnread(thread, { outcome: 'failure' })).toBe(false)

  // Waiting on the person.
  expect(leavesUnread(thread, { prompt: true })).toBe(true)
  expect(leavesUnread(thread, { awaitingUser: true })).toBe(true)
  expect(leavesUnread(thread, { awaitingUser: true, outcome: 'failure' })).toBe(true)
  // A group member's reply, the person's own chats, and a thread someone opened in a tab.
  expect(leavesUnread(member)).toBe(true)
  expect(leavesUnread(homeChat)).toBe(true)
  expect(leavesUnread(sideChat)).toBe(true)
  expect(leavesUnread(opened)).toBe(true)
  // Before the host has said which chats are the person's, every chat counts as theirs.
  host.ownChats = undefined
  expect(leavesUnread(thread)).toBe(true)
})
