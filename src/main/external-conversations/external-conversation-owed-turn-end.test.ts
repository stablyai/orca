// A turn told as it ended, with a send owed behind it: whom it answers is read from its own rows,
// never from the chat's pending delivery, which may be the owed send's; and its words are its own.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalConnectorClaim } from '../../shared/agent-session/journal/agent-journal-bot-message-fields'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { setConnectorClaimSource } from '../native-chat/agent-session-wire/recovery/structured-agent-session-connector-claims'
import { continuationEnvelopeOf } from '../native-chat/agent-session-wire/recovery/structured-agent-session-restart-continuation-envelope'
import { usageLimitContinueMutation } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue-message'
import type { ChatNews, ConversationChat } from './external-conversation-chat'
import { ChatDeliveries } from './external-conversation-chat-delivery'
import { ChatTurns } from './external-conversation-chat-turns'
import { endedTurn, type EndedChatTurn } from './external-conversation-ended-turn'
import type { ConversationEvent } from './external-conversation-events'

// The chat takes every delivery: its admission is all ChatDeliveries reads of the send.
vi.mock('./external-conversation-chat-send', () => ({
  deliverToChat: async (_chat: unknown, _link: unknown, delivery: { admitted?: () => void }) => {
    delivery.admitted?.()
    return { outcome: 'accepted' }
  }
}))

const thread = { source: 'slack' as const, externalId: 'T0TEAM:C0CHANNEL:1.0' }
const otherThread = { source: 'slack' as const, externalId: 'T0TEAM:C0OTHER:2.0' }
const link: ExternalConversationLink = {
  ...thread,
  sessionId: 'chat-1',
  agent: 'claude',
  paneKey: 'pane',
  createdAt: 0
}
const chat = { worktreeId: 'wt', sessionId: link.sessionId, agent: link.agent }
const stamp = (deliveryId: string, conversation = thread) => ({
  account: 'acct',
  conversation,
  deliveryId
})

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

function harness() {
  const deliveries = new ChatDeliveries(() => {})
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
    chatTurnOrigin: (sessionId, turnAt) => deliveries.origin(sessionId, turnAt),
    chatTurnOwedEnd: (sessionId, turnAt) => deliveries.owedEnd(sessionId, turnAt),
    chatTurnDelivered: (sessionId) => deliveries.pending(sessionId),
    chatTurnDelivery: () => undefined,
    chatTurnWaiting: () => false,
    runningTurnReported: () => false,
    workLinks: async () => [],
    promptsAudience: () => true,
    turnOpener: () => null,
    keepAdoptedTurn: () => {}
  })
  /** The thread's message the chat took, as the connector sends it. */
  const deliver = (deliveryId: string) =>
    deliveries.deliver(undefined, thread, chat, {
      text: 'from the thread',
      deliveryId,
      signal: new AbortController().signal
    })
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0))
  /** Ends a turn whose rows are read when `read` settles; what it told is read after. */
  const endWith = (read: () => Promise<EndedChatTurn>, owed: boolean) => {
    const before = events.length
    let started = false
    const news: ChatNews = {
      kind: 'turn-ended',
      sessionId: link.sessionId,
      outcome: 'success',
      readTurn: () => {
        started = true
        return read()
      },
      at: 10,
      ...(owed ? { owedSendBehind: true as const } : {})
    }
    turns.news(news)
    return {
      told: async () => {
        await expect.poll(() => started).toBe(true)
        // Let the end's reads settle before reading what it told.
        await settled()
        await settled()
        return events.slice(before)
      }
    }
  }
  const end = (turn: EndedChatTurn, owed: boolean) => endWith(async () => turn, owed).told()
  return { deliveries, deliver, end, endWith }
}

describe('a turn that ended with a send owed behind it', () => {
  it('never posts a local turn’s answer for the connector message queued behind it', async () => {
    const { deliveries, deliver, end } = harness()
    await deliver('d2')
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
    // The queued message's mark goes back to the turn it opens, which posts its own answer.
    expect(deliveries.pending(link.sessionId)).toBe(true)
    const answer = await end(
      {
        opener: connectorOpener,
        lastAssistantMessage: 'The deploy key expired.',
        turnItemId: 't2',
        stamps: [stamp('d2')]
      },
      false
    )
    expect(answer).toMatchObject([
      { origin: 'delivery', lastAssistantMessage: 'The deploy key expired.' }
    ])
    expect(deliveries.pending(link.sessionId)).toBe(false)
  })

  it('posts a connector turn’s answer now, and the mail behind it stays in Orca', async () => {
    const { deliver, end } = harness()
    await deliver('d1')
    const answer = await end(
      {
        opener: connectorOpener,
        lastAssistantMessage: 'Starting a worker.',
        turnItemId: 't1',
        stamps: [stamp('d1')]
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
    const { deliveries, deliver, end } = harness()
    await deliver('d1')
    await deliver('d2')
    const first = await end(
      {
        opener: connectorOpener,
        lastAssistantMessage: 'First answer.',
        turnItemId: 't1',
        stamps: [stamp('d1')]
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
        stamps: [stamp('d2')]
      },
      false
    )
    expect(second).toMatchObject([{ origin: 'delivery', lastAssistantMessage: 'Second answer.' }])
  })

  it('takes every mark its rows name, its opener’s and a steer’s, leaving the mail none', async () => {
    const { deliveries, deliver, end } = harness()
    await deliver('d1')
    await deliver('d3')
    const answer = await end(
      {
        opener: connectorOpener,
        lastAssistantMessage: 'Both answered.',
        turnItemId: 't1',
        stamps: [stamp('d1'), stamp('d3')]
      },
      true
    )
    expect(answer).toMatchObject([{ origin: 'delivery', lastAssistantMessage: 'Both answered.' }])
    expect(deliveries.pending(link.sessionId)).toBe(false)
    const mail = await end(
      { opener: workerMail, lastAssistantMessage: 'Private reply.', turnItemId: 't2' },
      false
    )
    expect(mail).toEqual([])
  })

  it('hides its marks from the mail’s turn while its own rows are still being read', async () => {
    const { deliveries, deliver, end, endWith } = harness()
    await deliver('d1')
    let read: (turn: EndedChatTurn) => void = () => {}
    const first = endWith(
      () =>
        new Promise<EndedChatTurn>((resolve) => {
          read = resolve
        }),
      true
    )
    // The mail's turn ends before the first turn's rows are read.
    const mail = await end(
      { opener: workerMail, lastAssistantMessage: 'Private reply.', turnItemId: 't2' },
      false
    )
    expect(mail).toEqual([])
    read({
      opener: connectorOpener,
      lastAssistantMessage: 'The answer.',
      turnItemId: 't1',
      stamps: [stamp('d1')]
    })
    expect(await first.told()).toMatchObject([
      { origin: 'delivery', lastAssistantMessage: 'The answer.' }
    ])
    expect(deliveries.pending(link.sessionId)).toBe(false)
  })

  it('reads another conversation’s message as not this one’s', async () => {
    const { end } = harness()
    const elsewhere = await end(
      {
        opener: connectorOpener,
        lastAssistantMessage: 'For the other thread.',
        turnItemId: 't1',
        stamps: [stamp('dx', otherThread)]
      },
      true
    )
    expect(elsewhere).toEqual([])
  })

  it('an unreadable turn proves nothing: it posts nothing and gives the mail no mark', async () => {
    const { deliveries, deliver, end, endWith } = harness()
    await deliver('d1')
    expect(await end({}, true)).toEqual([])
    expect(deliveries.pending(link.sessionId)).toBe(false)
    await deliver('d2')
    const rejected = endWith(() => Promise.reject(new Error('journal gone')), true)
    expect(await rejected.told()).toEqual([])
    expect(deliveries.pending(link.sessionId)).toBe(false)
    const mail = await end(
      { opener: workerMail, lastAssistantMessage: 'Private reply.', turnItemId: 't3' },
      false
    )
    expect(mail).toEqual([])
  })
})

describe('an owed end’s rows', () => {
  const TURN = 'turn-1'
  const CURSOR = { epoch: 'e1', sequence: 10 }
  function chatWith(items: AgentJournalRenderItem[], openerRows: 'read' | 'fail' = 'read') {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader calls only these journal reads.
    return {
      journalReads: async () => ({
        operationWindow: async () => ({ snapshot: { items, submissions: [], cursor: CURSOR } }),
        canonicalItemIds: async () => {
          if (openerRows === 'fail') {
            throw new Error('unreadable')
          }
          return []
        }
      })
    } as unknown as ConversationChat
  }
  function journal(opener: unknown = said('Fix the build.', { connectorDelivery: stamp('d1') })) {
    seq = 0
    return [
      row('u1', opener),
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

  afterEach(() => setConnectorClaimSource(null))

  it('give the turn’s own words, even with the owed send’s row after them', async () => {
    const chatOf = chatWith(journal())
    const owed = await endedTurn(chatOf, 'chat', TURN, CURSOR, { ownWords: true })
    expect(owed.lastAssistantMessage).toBe('Fixed it.')
    expect(owed.connectorMessages).toEqual([{ conversation: thread }])
    // Read as any other end reads it, the owed send's row hides the answer.
    const latest = await endedTurn(chatOf, 'chat', TURN, CURSOR)
    expect(latest.lastAssistantMessage).toBeUndefined()
  })

  it('give no words, never another turn’s, when the turn wrote none', async () => {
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

  it('never stand a report queued behind for an opener they can’t name', async () => {
    const { end } = harness()
    const items = journal(said('Summarize my private notes.'))
    // The owed send is mail finishing what the thread asked: by position it would read as the opener.
    items[3] = row(
      'mail',
      said('Worker report.', {
        from: {
          kind: 'agent',
          orchestration: { message: 'mail-notice', mailbox: 'run:1' },
          senders: [{ toConversation: true, relation: 'worker' }]
        }
      })
    )
    const turn = await endedTurn(chatWith(items, 'fail'), 'chat', TURN, CURSOR, { ownWords: true })
    expect(turn.opener).toBeUndefined()
    expect(await end(turn, true)).toEqual([])
  })

  const claimElsewhere: AgentJournalConnectorClaim = {
    cutTurnId: 'cut',
    cutKind: 'restart',
    origin: [stamp('dx', otherThread)]
  }
  // The real writers of a continuation sent after a restart or a usage limit cut the turn.
  const continuations = {
    restart: async () =>
      (await continuationEnvelopeOf('chat', 1, { activity: false, work: { id: 'cut' } }, 'c1'))
        .body,
    'usage limit': async () =>
      (
        await usageLimitContinueMutation({
          sessionId: 'chat',
          cut: { turnItemId: 'cut', resetsAt: 0 },
          at: 0,
          expectedRuntimeFence: 1
        })
      ).body
  }

  for (const [writer, write] of Object.entries(continuations)) {
    it(`of a ${writer} continuation claiming another conversation’s requests post nothing here`, async () => {
      setConnectorClaimSource(async () => claimElsewhere)
      const body = await write()
      expect(body.connectorClaim).toBeDefined()
      expect(body.connectorConversation).toBeUndefined()
      const turn = await endedTurn(chatWith(journal(body)), 'chat', TURN, CURSOR, {
        ownWords: true
      })
      const { end } = harness()
      expect(await end(turn, true)).toEqual([])
    })

    it(`of a ${writer} continuation claiming this conversation’s requests post here`, async () => {
      setConnectorClaimSource(async (_sessionId, cut) => ({
        cutTurnId: cut.turnId,
        cutKind: cut.kind,
        origin: [stamp('d1')]
      }))
      const turn = await endedTurn(chatWith(journal(await write())), 'chat', TURN, CURSOR, {
        ownWords: true
      })
      const { end } = harness()
      expect(await end(turn, true)).toMatchObject([
        { origin: 'delivery', lastAssistantMessage: 'Fixed it.' }
      ])
    })
  }
})
