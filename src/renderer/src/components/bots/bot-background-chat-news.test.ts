import { describe, expect, it } from 'vitest'
import type { AgentAttentionSurface } from '@/attention/agent-attention-contract'
import { resolveAgentAttention } from '@/attention/agent-attention-policy'
import type { AgentSessionAttentionEdge } from '../../../../shared/agent-session/view/agent-session-attention'
import { structuredAgentSessionStatusPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-tab'
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isBotBackgroundChatNews } from './bot-background-chat-news'

const HOME = 'folder:bot-home'
const THREAD = 'slack-thread-session'
const SIDE = 'own-side-chat-session'
const HOME_CHAT = 'home-chat-session'
const SCOPE: AgentSessionExecutionLocation = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: HOME,
  workspaceKind: 'folder'
}

// A bot's tabless session as the structured surface sees it: admitted, never on screen.
const standInSurface: AgentAttentionSurface = {
  hasLiveSession: () => true,
  admitSurface: (subject) => ({ admitted: true, groupId: subject.surfaceKey.split(':')[0]! }),
  isSurfaceViewed: () => false,
  isWorkspaceViewed: () => false,
  isWorkspaceActive: () => true,
  isWorkspaceMuted: () => false,
  resolveViewedSubjectKey: () => null
}

function completion(
  sessionId: string,
  extra: { awaitingUser?: true; outcome?: 'success' | 'failure' } = {}
): AgentSessionAttentionEdge {
  return {
    type: 'completion',
    completion: {
      scope: SCOPE,
      sessionId,
      turnId: 't1',
      outcome: extra.outcome ?? 'success',
      completedAt: 1,
      ...(extra.awaitingUser ? { awaitingUser: true as const } : {})
    }
  }
}

function prompt(sessionId: string): AgentSessionAttentionEdge {
  return {
    type: 'prompt',
    prompt: { scope: SCOPE, sessionId, promptId: 'p1', raisedAt: 1 }
  }
}

/** What a finished turn in a bot's tabless session writes for the bot's home. */
function unreadFor(
  edge: AgentSessionAttentionEdge,
  own: { known: false } | { known: true; paneKeys: readonly string[] } = {
    known: true,
    paneKeys: [structuredAgentSessionStatusPaneKey(SIDE)]
  }
) {
  const sessionId = edge.type === 'prompt' ? edge.prompt.sessionId : edge.completion.sessionId
  const decision = resolveAgentAttention(
    {
      subject: { workspaceId: HOME, surfaceKey: structuredAgentSessionStatusPaneKey(sessionId) },
      reason: 'agent-completion',
      settlesTurn: true,
      hasFreshActivityEvidence: true,
      chatListOnlyNews: isBotBackgroundChatNews({
        edge,
        standIn: true,
        homeChatSessionId: HOME_CHAT,
        ownChatPaneKeys: own.known ? own.paneKeys : undefined
      })
    },
    standInSurface
  )
  expect(decision.admitted).toBe(true)
  // Its notification still goes out whatever the row shows.
  expect(decision.admitted && decision.delivery.workspaceId).toBe(HOME)
  return decision.admitted ? decision.unread : undefined
}

describe('a bot tabless session turn and its home unread', () => {
  it('leaves the home read when a thread or run settles with nothing waiting on the person', () => {
    expect(unreadFor(completion(THREAD))).toBeNull()
    expect(unreadFor(completion(THREAD, { outcome: 'failure' }))).toBeNull()
  })

  it('still marks the home when the turn leaves the person something to answer', () => {
    expect(unreadFor(prompt(THREAD))).not.toBeNull()
    expect(unreadFor(completion(THREAD, { awaitingUser: true }))).not.toBeNull()
    expect(unreadFor(completion(THREAD, { awaitingUser: true, outcome: 'failure' }))).not.toBeNull()
  })

  it("still marks the home for the person's own chats with the bot", () => {
    expect(unreadFor(completion(HOME_CHAT))).not.toBeNull()
    expect(unreadFor(completion(SIDE))).not.toBeNull()
    // Before the host has said which chats are the person's, every chat counts as theirs.
    expect(unreadFor(completion(THREAD), { known: false })).not.toBeNull()
  })

  it('keeps today’s unread for real tabs', () => {
    expect(
      isBotBackgroundChatNews({
        edge: completion(THREAD),
        standIn: false,
        homeChatSessionId: HOME_CHAT,
        ownChatPaneKeys: []
      })
    ).toBe(false)
  })
})
