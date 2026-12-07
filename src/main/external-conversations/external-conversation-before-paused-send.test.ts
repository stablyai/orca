import { expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { sendAgentTurn } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import { chatPaneKey } from './external-conversation-chat'
import { ChatDeliveries } from './external-conversation-chat-delivery'
import { ChatTurns } from './external-conversation-chat-turns'
import type { EndedChatTurn } from './external-conversation-ended-turn'
import type { ConversationEvent } from './external-conversation-events'
import type { ConversationReplyFill } from './external-conversation-reply-fill'

vi.mock('../runtime/orchestration/turn-delivery/send-agent-turn', () => ({
  sendAgentTurn: vi.fn()
}))

// R's end was held back by S, a thread message the chat took while it was pending, and is told
// just before S's end once the pause refuses S. S's delivery mark is S's own: R's end never reads
// as the thread's for it, and S's end takes it.
const sessionId = 'chat-1'
const THREAD = { source: 'slack' as const, externalId: 'T1:C1:1.2:UBOT' }
const link: ExternalConversationLink = {
  ...THREAD,
  sessionId,
  agent: 'antigravity',
  paneKey: chatPaneKey(sessionId),
  createdAt: 0,
  bot: { kind: 'bot', botId: 'bot-1' }
}
const PAUSED = agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
  selection: { which: 'model', model: 'Gemini 4 Neon' }
})
const stamp = (deliveryId: string) => ({ account: 'account-a', conversation: THREAD, deliveryId })
// S: the refused thread message, or a message typed in Orca the thread never sent.
const THREAD_S = { key: 'orca:s', stamps: [stamp('s-delivery')] }
const LOCAL_S = { key: 'orca:typed', stamps: [] }

async function pendingThreadSend(id = 's') {
  const pending = {
    clientMessageId: id,
    fence: 1,
    payloadFingerprint: id,
    dispatchState: 'pending' as const,
    providerItemId: null,
    reason: null,
    submittedAt: 1,
    resolvedAt: null
  }
  vi.mocked(sendAgentTurn).mockResolvedValue({ kind: 'sent', submission: pending })
  const host = {
    deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
    journalReads: async () => ({ submission: async () => pending })
  }
  const chats = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: delivery reads only the store and the send's journal row.
    current: () => host as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    ensure: async () => host as never,
    onChanged: () => () => {}
  }
  const deliveries = new ChatDeliveries(vi.fn())
  await deliveries.deliver(
    chats,
    THREAD,
    { worktreeId: 'home', sessionId, agent: 'antigravity' },
    {
      text: 'and the docs?',
      deliveryId: `${id}-delivery`,
      reply: { account: 'account-a' },
      signal: new AbortController().signal
    }
  )
  await vi.waitFor(() => expect(deliveries.pending(sessionId)).toBe(true))
  return deliveries
}

function chatOf(deliveries: ChatDeliveries, fill: ConversationReplyFill, chatLink = link) {
  const emitted: ConversationEvent[] = []
  const chats = new ChatTurns({
    setTimer: () => ({ cancel: () => {} }),
    now: () => 50_000,
    workerActivities: async () => null,
    linkedFor: () => ({ link: chatLink, workspace: { worktreeId: 'wt', sshHostId: null } }),
    emit: (event) => emitted.push(event),
    readHookRow: () => null,
    pendingPrompt: () => null,
    chatTurnOrigin: (id, at, before) => deliveries.origin(id, at, before),
    chatTurnDelivered: () => false,
    chatTurnDelivery: () => undefined,
    chatTurnSends: () => [],
    runningTurnReported: () => false,
    workLinks: async () => [],
    promptsAudience: () => true,
    turnOpener: () => null,
    keepAdoptedTurn: () => {},
    replyFill: () => fill
  })
  const tellBeforeAndPaused = async (r: EndedChatTurn, s = THREAD_S) => {
    chats.news({
      kind: 'turn-ended',
      sessionId,
      outcome: 'success',
      requestId: 'r',
      beforePausedSend: s.key,
      readTurn: async () => r,
      at: 10_000
    })
    chats.news({
      kind: 'turn-ended',
      sessionId,
      outcome: 'failure',
      requestId: s.key,
      failure: PAUSED,
      pausedBeforeAgent: true,
      readTurn: async () => ({ failure: PAUSED, stamps: s.stamps }),
      at: 10_001
    })
    await vi.waitFor(() => expect(deliveries.pending(sessionId)).toBe(false))
    for (let turn = 0; turn < 30; turn++) {
      await Promise.resolve()
    }
  }
  return { emitted, tellBeforeAndPaused }
}

it('never tells the thread an Orca turn’s answer under a refused thread message’s mark', async () => {
  const fill = vi.fn<ConversationReplyFill>(async () => ({ covered: new Set(), paused: false }))
  const chat = chatOf(await pendingThreadSend(), fill)
  await chat.tellBeforeAndPaused({ lastAssistantMessage: 'Done in Orca: the build is green.' })
  // Nothing reaches the thread: not R's answer, and no failure from S's refusal.
  expect(chat.emitted).toEqual([])
  expect(fill).not.toHaveBeenCalled()
})

it('still answers through the outbox for an R that answered a thread message', async () => {
  const fill = vi.fn<ConversationReplyFill>(async () => ({
    covered: new Set([THREAD.externalId]),
    paused: false
  }))
  const chat = chatOf(await pendingThreadSend(), fill)
  await chat.tellBeforeAndPaused({
    turnItemId: 'item:r',
    lastAssistantMessage: 'The docs are updated.',
    stamps: [stamp('r-delivery')]
  })
  expect(fill).toHaveBeenCalledTimes(1)
  expect(fill.mock.calls[0]?.[0]).toMatchObject({ turnItemId: 'item:r', prose: '' })
  expect(chat.emitted).toEqual([
    expect.objectContaining({ kind: 'turn-ended', stateOnly: true, stopReason: 'success' })
  ])
  expect(chat.emitted[0]).not.toHaveProperty('failure')
})

// R answered a thread message, so the mark is R's own; S was typed in Orca. R's end takes the mark,
// and S's refusal, a turn begun in Orca, never reaches the thread.
const R_ANSWERED = {
  turnItemId: 'item:r',
  lastAssistantMessage: 'The docs are updated.',
  stamps: [stamp('r-delivery')]
}

it('lets an end told before a refused Orca message take its own delivery mark', async () => {
  const fill = vi.fn<ConversationReplyFill>(async () => ({
    covered: new Set([THREAD.externalId]),
    paused: false
  }))
  const chat = chatOf(await pendingThreadSend('r'), fill)
  await chat.tellBeforeAndPaused(R_ANSWERED, LOCAL_S)
  expect(fill).toHaveBeenCalledTimes(1)
  expect(chat.emitted).toEqual([
    expect.objectContaining({ kind: 'turn-ended', stateOnly: true, stopReason: 'success' })
  ])
})

it('answers a bot Chat’s delivered turn told before a refused Orca message', async () => {
  const fill = vi.fn<ConversationReplyFill>(async () => ({
    covered: new Set([THREAD.externalId]),
    paused: false
  }))
  const shared = { ...link, bot: { kind: 'bot-chat' as const, botId: 'bot-1' } }
  const chat = chatOf(await pendingThreadSend('r'), fill, shared)
  await chat.tellBeforeAndPaused(R_ANSWERED, LOCAL_S)
  expect(fill).toHaveBeenCalledTimes(1)
  expect(chat.emitted.filter((event) => 'failure' in event)).toEqual([])
})
