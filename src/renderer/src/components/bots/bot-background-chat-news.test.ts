import { expect, it } from 'vitest'
import type { AgentAttentionSurface } from '@/attention/agent-attention-contract'
import { resolveAgentAttention } from '@/attention/agent-attention-policy'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import type { AgentSessionAttentionEdge } from '../../../../shared/agent-session/view/agent-session-attention'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { isBotBackgroundChatNews } from './bot-background-chat-news'

const HOME = 'folder:bot-home'
const HOME_CHAT = 'home-chat-session'
const SCOPE: AgentSessionExecutionLocation = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: HOME,
  workspaceKind: 'folder'
}

const tabFor = (sessionId: string): Tab =>
  makeStructuredChatTab({ id: `tab-${sessionId}`, worktreeId: HOME, entityId: sessionId })
const thread = tabFor('slack-thread-session')
const sideChat = tabFor('own-side-chat-session')
const homeChat = tabFor(HOME_CHAT)
const member = tabFor('bot-group-member-1')
const opened = tabFor('opened-thread-session')
const standIns = [thread, sideChat, homeChat, member]

// Every tab here is admitted and off screen, so only the bot rule decides its unread.
const offScreen: AgentAttentionSurface = {
  hasLiveSession: () => true,
  admitSurface: (subject) => ({ admitted: true, groupId: subject.surfaceKey }),
  isSurfaceViewed: () => false,
  isWorkspaceViewed: () => false,
  isWorkspaceActive: () => true,
  isWorkspaceMuted: () => false,
  resolveViewedSubjectKey: () => null
}

function completion(
  tab: Tab,
  extra: { awaitingUser?: true; outcome?: 'success' | 'failure' } = {}
): AgentSessionAttentionEdge {
  return {
    type: 'completion',
    completion: {
      scope: SCOPE,
      sessionId: tab.entityId,
      turnId: 't1',
      outcome: extra.outcome ?? 'success',
      completedAt: 1,
      ...(extra.awaitingUser ? { awaitingUser: true as const } : {})
    }
  }
}

function prompt(tab: Tab): AgentSessionAttentionEdge {
  return {
    type: 'prompt',
    prompt: { scope: SCOPE, sessionId: tab.entityId, promptId: 'p1', raisedAt: 1 }
  }
}

/** Whether the turn left the bot's home unread; its notification goes out either way. */
function leavesUnread(
  tab: Tab,
  edge: AgentSessionAttentionEdge,
  ownChats: readonly string[] | 'unknown' = [chatPaneKey(sideChat.entityId)]
): boolean {
  const decision = resolveAgentAttention(
    {
      subject: { workspaceId: HOME, surfaceKey: chatPaneKey(tab.entityId) },
      reason: 'agent-completion',
      settlesTurn: true,
      hasFreshActivityEvidence: true,
      chatListOnlyNews: isBotBackgroundChatNews({
        edge,
        tab,
        standIns,
        homeChatSessionId: HOME_CHAT,
        ownChatPaneKeys: ownChats === 'unknown' ? undefined : ownChats
      })
    },
    offScreen
  )
  if (!decision.admitted) {
    throw new Error(`not delivered: ${decision.cause}`)
  }
  expect(decision.delivery.workspaceId).toBe(HOME)
  return decision.unread !== null
}

it("a bot's tabless thread that settles is delivered but leaves its home read; anything else keeps today's unread", () => {
  expect(leavesUnread(thread, completion(thread))).toBe(false)
  expect(leavesUnread(thread, completion(thread, { outcome: 'failure' }))).toBe(false)

  // Waiting on the person.
  expect(leavesUnread(thread, prompt(thread))).toBe(true)
  expect(leavesUnread(thread, completion(thread, { awaitingUser: true }))).toBe(true)
  expect(leavesUnread(thread, completion(thread, { awaitingUser: true, outcome: 'failure' }))).toBe(
    true
  )
  // A group member's reply, the person's own chats, and a thread someone opened in a tab.
  expect(leavesUnread(member, completion(member))).toBe(true)
  expect(leavesUnread(homeChat, completion(homeChat))).toBe(true)
  expect(leavesUnread(sideChat, completion(sideChat))).toBe(true)
  expect(leavesUnread(opened, completion(opened))).toBe(true)
  // Before the host has said which chats are the person's, every chat counts as theirs.
  expect(leavesUnread(thread, completion(thread), 'unknown')).toBe(true)
})
