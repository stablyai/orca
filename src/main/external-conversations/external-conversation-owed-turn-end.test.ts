// A turn told as it ended, with a send owed behind it: whom it answers is read from its own rows,
// never from the chat's pending delivery, which may be the owed send's; and its words are its own.
import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ChatNews, ConversationChat } from './external-conversation-chat'
import { ChatDeliveries } from './external-conversation-chat-delivery'
import { ChatTurns } from './external-conversation-chat-turns'
import { endedTurn, type EndedChatTurn } from './external-conversation-ended-turn'
import type { ConversationEvent } from './external-conversation-events'

const thread = { source: 'slack' as const, externalId: 'T0TEAM:C0CHANNEL:1.0' }
const link: ExternalConversationLink = {
  ...thread,
  sessionId: 'chat-1',
  agent: 'claude',
  paneKey: 'pane',
  createdAt: 0
}
const chat = { worktreeId: 'wt', sessionId: link.sessionId, agent: link.agent }

let seq = 0
const row = (itemId: string, body: unknown, extra: Record<string, unknown> = {}) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: journal rows with only the fields the readers read.
  ({
    itemId,
    revision: 1,
    sequence: ++seq,
    observedAt: seq,
    body,
    ...extra
  }) as AgentJournalRenderItem
const said = (text: string, extra: Record<string, unknown> = {}) => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }],
  ...extra
})

// Typed in Orca: no connector field on it.
const localOpener = row('local', said('Summarize my private notes.'))
const connectorOpener = row('thread', said('What broke?', { origin: 'connector' }))
const workerMail = row('mail', said('Setup succeeded.'))

function harness(marks: number) {
  const deliveries = new ChatDeliveries(() => {})
  for (let index = 0; index < marks; index += 1) {
    deliveries.adopt(thread, chat, 'from the thread')
  }
  const events: Extract<ConversationEvent, { kind: 'turn-ended' }>[] = []
  const turns = new ChatTurns({
    setTimer: () => ({ cancel: () => {} }),
    now: () => 10,
    workerActivities: async () => null,
    linkedFor: () => ({ link, workspace: { worktreeId: 'wt', sshHostId: null } }),
    emit: (event) => {
      if (event.kind === 'turn-ended') {
        events.push(event)
      }
    },
    readHookRow: () => null,
    pendingPrompt: () => null,
    chatTurnOrigin: (sessionId, turnAt, owed) => deliveries.origin(sessionId, turnAt, owed),
    chatTurnDelivered: (sessionId) => deliveries.pending(sessionId),
    chatTurnDelivery: () => undefined,
    chatTurnWaiting: () => false,
    runningTurnReported: () => false,
    workLinks: async () => [],
    promptsAudience: () => true,
    turnOpener: () => null,
    keepAdoptedTurn: () => {}
  })
  const end = async (turn: EndedChatTurn, owed: boolean) => {
    const before = events.length
    let read = false
    const news: ChatNews = {
      kind: 'turn-ended',
      sessionId: link.sessionId,
      outcome: 'success',
      readTurn: async () => {
        read = true
        return turn
      },
      at: 10,
      ...(owed ? { owedSendBehind: true as const } : {})
    }
    turns.news(news)
    await expect.poll(() => read).toBe(true)
    // Let the end's reads settle before reading what it told.
    await new Promise((resolve) => setTimeout(resolve, 0))
    return events.slice(before)
  }
  return { deliveries, end }
}

describe('a turn that ended with a send owed behind it', () => {
  it('never posts a local turn’s answer for the connector message queued behind it', async () => {
    const { deliveries, end } = harness(1)
    const local = await end(
      {
        opener: localOpener,
        lastAssistantMessage: 'Your notes say…',
        turnItemId: 't1',
        stamps: []
      },
      true
    )
    expect(local).toEqual([])
    // The queued message's mark stays for the turn it opens, which posts its own answer.
    expect(deliveries.pending(link.sessionId)).toBe(true)
    const answer = await end(
      {
        opener: connectorOpener,
        lastAssistantMessage: 'The deploy key expired.',
        turnItemId: 't2',
        connectorMessages: [{}]
      },
      false
    )
    expect(answer).toMatchObject([
      { origin: 'delivery', lastAssistantMessage: 'The deploy key expired.' }
    ])
    expect(deliveries.pending(link.sessionId)).toBe(false)
  })

  it('posts a connector turn’s answer now, and the mail behind it stays in Orca', async () => {
    const { end } = harness(1)
    const answer = await end(
      {
        opener: connectorOpener,
        lastAssistantMessage: 'Starting a worker.',
        turnItemId: 't1',
        connectorMessages: [{}]
      },
      true
    )
    expect(answer).toMatchObject([
      { origin: 'delivery', lastAssistantMessage: 'Starting a worker.' }
    ])
    const mail = await end(
      { opener: workerMail, lastAssistantMessage: 'Noted in Orca.', turnItemId: 't2' },
      false
    )
    expect(mail).toEqual([])
  })

  it('takes only its own mark when another thread message is owed behind it', async () => {
    const { deliveries, end } = harness(2)
    const first = await end(
      {
        opener: connectorOpener,
        lastAssistantMessage: 'First answer.',
        turnItemId: 't1',
        connectorMessages: [{}]
      },
      true
    )
    expect(first).toMatchObject([{ origin: 'delivery', lastAssistantMessage: 'First answer.' }])
    expect(deliveries.pending(link.sessionId)).toBe(true)
    const second = await end(
      {
        opener: connectorOpener,
        lastAssistantMessage: 'Second answer.',
        turnItemId: 't2',
        connectorMessages: [{}]
      },
      false
    )
    expect(second).toMatchObject([{ origin: 'delivery', lastAssistantMessage: 'Second answer.' }])
  })

  it('reads another conversation’s message as not this one’s', async () => {
    const { deliveries, end } = harness(1)
    const elsewhere = await end(
      {
        opener: connectorOpener,
        lastAssistantMessage: 'For the other thread.',
        turnItemId: 't1',
        connectorMessages: [{ conversation: { source: 'slack', externalId: 'T0TEAM:C0OTHER:2.0' } }]
      },
      true
    )
    expect(elsewhere).toEqual([])
    expect(deliveries.pending(link.sessionId)).toBe(true)
  })

  it('an unreadable turn proves nothing, so it posts nothing', async () => {
    const { deliveries, end } = harness(1)
    expect(await end({}, true)).toEqual([])
    expect(deliveries.pending(link.sessionId)).toBe(true)
  })
})

describe('an owed end’s words', () => {
  const TURN = 'turn-1'
  const CURSOR = { epoch: 'e1', sequence: 10 }
  function chatWith(items: AgentJournalRenderItem[]) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader calls only this journal read.
    return {
      journalReads: async () => ({
        operationWindow: async () => ({ snapshot: { items, submissions: [], cursor: CURSOR } }),
        canonicalItemIds: async () => []
      })
    } as unknown as ConversationChat
  }
  function journal() {
    seq = 0
    return [
      row('u1', said('Fix the build.', { origin: 'connector' })),
      row('t1', { kind: 'turn', turnId: TURN, state: 'completed', userItemId: 'u1' }),
      row(
        'a1',
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Fixed it.' }] },
        { turnScope: { kind: 'turn', turnItemId: 't1' } }
      ),
      // The owed send's own row, after the turn's answer.
      row('mail', said('Worker status: done.'))
    ]
  }

  it('are the turn’s own, even with the owed send’s row after them', async () => {
    const chatOf = chatWith(journal())
    const owed = await endedTurn(chatOf, 'chat', TURN, CURSOR, { ownWords: true })
    expect(owed.lastAssistantMessage).toBe('Fixed it.')
    expect(owed.connectorMessages).toEqual([{}])
    // Read as any other end reads it, the owed send's row hides the answer.
    const latest = await endedTurn(chatOf, 'chat', TURN, CURSOR)
    expect(latest.lastAssistantMessage).toBeUndefined()
  })

  it('are none, never another turn’s, when the turn wrote none', async () => {
    const items = journal().filter((item) => item.itemId !== 'a1')
    seq = 0
    const earlier = row('a0', {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'An earlier turn’s words.' }]
    })
    const owed = await endedTurn(chatWith([earlier, ...items]), 'chat', TURN, CURSOR, {
      ownWords: true
    })
    expect(owed.lastAssistantMessage).toBeUndefined()
  })
})
