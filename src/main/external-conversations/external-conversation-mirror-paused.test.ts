import { expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import type { AgentJournalTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { chatPaneKey } from './external-conversation-chat'
import { ChatTurns } from './external-conversation-chat-turns'
import type { EndedChatTurn } from './external-conversation-ended-turn'
import type { ConversationTurnEnd } from './slack-mirror-held'

// The owner typed into an idle bot chat that mirrors to its Slack thread, so the message was posted
// there. When the pause refuses it, no turn ran: the mirror gets no turn end and no failure.
const sessionId = 'chat-1'
const paneKey = chatPaneKey(sessionId)
const link: ExternalConversationLink = {
  source: 'slack',
  externalId: 'T0TEAM:C0CHANNEL:1.0:U0BOT',
  sessionId,
  agent: 'antigravity',
  paneKey,
  createdAt: 0,
  bot: { kind: 'bot', botId: 'bot-1' }
}
const PAUSED = agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
  selection: { which: 'model', model: 'Gemini 4 Neon' }
})

function mirroredChat() {
  const released: ConversationTurnEnd[] = []
  const chats = new ChatTurns({
    setTimer: () => ({ cancel: () => {} }),
    now: () => 50_000,
    workerActivities: async () => null,
    linkedFor: () => ({ link, workspace: { worktreeId: 'wt', sshHostId: null } }),
    emit: () => {},
    readHookRow: () => null,
    pendingPrompt: () => null,
    // The owner's own message: not the thread's delivery, so the thread didn't hear its turn.
    chatTurnOrigin: () => 'local',
    chatTurnDelivered: () => false,
    chatTurnDelivery: () => undefined,
    chatTurnSends: () => [],
    runningTurnReported: () => false,
    workLinks: async () => [],
    promptsAudience: () => true,
    turnOpener: () => null,
    keepAdoptedTurn: () => {},
    mirrorTurn: () => ({ release: (event) => released.push(event) })
  })
  const end = async (outcome: AgentJournalTurnOutcome, paused: boolean) => {
    chats.news({
      kind: 'turn-ended',
      sessionId,
      outcome,
      ...(paused ? { pausedBeforeAgent: true as const, failure: PAUSED } : {}),
      readTurn: async (): Promise<EndedChatTurn> => (paused ? { failure: PAUSED } : {}),
      at: 10_000
    })
    for (let turn = 0; turn < 20; turn++) {
      await Promise.resolve()
    }
  }
  return { released, end }
}

it('gives the mirror no turn end for an owner’s message the pause refused', async () => {
  const chat = mirroredChat()
  await chat.end('failure', true)
  expect(chat.released).toEqual([])
})

it('still ends a mirrored turn that ran and failed', async () => {
  const chat = mirroredChat()
  await chat.end('failure', false)
  expect(chat.released).toEqual([
    expect.objectContaining({ kind: 'turn-ended', stopReason: 'failure', mirror: true })
  ])
})
