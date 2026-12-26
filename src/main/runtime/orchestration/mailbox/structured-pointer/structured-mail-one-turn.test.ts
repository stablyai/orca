// A chat's queued mail goes as one card per pass, against the real database: nothing lost, nothing
// twice, oldest first, and mail that needs action never waits for the burst window.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import type { MessageType } from '../../db/orchestration-records'
import type { StructuredSendAnswer } from '../../../../native-chat/agent-session-journal/submissions/journal-mail-observation'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  orchestrationMailNotice,
  type AgentMessageSource
} from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { ChatMailPlace } from '../../../../../shared/connectors/external-conversation-link'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type {
  StructuredMailboxPointerHost,
  StructuredMailReportItem
} from './structured-mailbox-pointer-host-contract'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/items/bot-item-mail-sender'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'

const SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000001')
const MAILBOX = `orca_session_id:${SESSION}`

type Card = {
  operationId: string
  body: AgentJournalMessageItem
  /** 'handing-over': handed to the agent, with no answer yet. */
  state: 'accepted' | 'waiting' | 'handing-over' | 'withdrawn' | 'unknown' | 'rejected-recovered'
}

/** The chat's journal: cards it admitted, by operation id. Survives a restart of the lane. */
class Chat {
  cards = new Map<string, Card>()
  idle = true
  /** A crash inside the send: 'before' admission; 'unjoined', once the journal has the card but
   *  before the lane hears it was admitted; or 'after' that, before the send returns. */
  crash: 'before' | 'unjoined' | 'after' | null = null
  /** The journal epoch its observations are read in. */
  epoch = 'epoch-1'
  /** The chat can't say whether the agent got what it was handed. */
  inDoubt = false
  /** Cards wait in the chat's queue instead of being handed over at once. */
  queues = false
  /** Waiting cards a failed send left held. */
  paused = new Set<string>()
  /** A card handed over starts a turn: the chat is working from then on. */
  startsTurns = false
  /** Called after each card is admitted. */
  afterSend: () => void = () => undefined
  /** The session each card went to, by operation id. */
  sessions = new Map<string, string>()

  host(): StructuredMailboxPointerHost {
    const observe = (operationId: string): StructuredSendAnswer => {
      const state = this.cards.get(operationId)?.state
      if (state === 'handing-over') {
        return { kind: 'waiting', handingOver: true }
      }
      if (state === 'rejected-recovered') {
        return { kind: 'rejected', recovered: true, cancelled: false }
      }
      return state ? { kind: state } : { kind: 'absent' }
    }
    return {
      send: async (input) => {
        if (this.crash === 'before') {
          return new Promise(() => undefined)
        }
        if (!input.stillOwed()) {
          return { kind: 'obsolete' }
        }
        if (!this.cards.has(input.operationId)) {
          this.cards.set(input.operationId, {
            operationId: input.operationId,
            body: input.body,
            state: this.inDoubt ? 'unknown' : this.queues ? 'waiting' : 'accepted'
          })
        }
        if (this.crash === 'unjoined') {
          return new Promise(() => undefined)
        }
        input.admitted?.()
        if (this.crash === 'after') {
          return new Promise(() => undefined)
        }
        if (this.startsTurns) {
          this.idle = false
        }
        this.sessions.set(input.operationId, input.sessionId)
        this.afterSend()
        if (this.inDoubt) {
          return { kind: 'sent', state: 'unknown' }
        }
        // As the journal stored it, whatever the chat does after.
        return this.cards.get(input.operationId)?.state === 'waiting'
          ? { kind: 'queued' }
          : { kind: 'sent', state: 'accepted' }
      },
      observe: async (_sessionId, operationId) => observe(operationId),
      observeMail: async (attempt) => ({
        epoch: this.epoch,
        state: observe(attempt.operation_id),
        body: this.cards.get(attempt.operation_id)?.body ?? null,
        withdrawal:
          this.cards.get(attempt.operation_id)?.state === 'withdrawn' ? 'system' : 'unknown'
      }),
      wakeQueue: () => undefined,
      withdraw: async (_sessionId, operationId) => {
        const card = this.cards.get(operationId)
        if (card?.state === 'waiting') {
          card.state = 'withdrawn'
        }
        return observe(operationId)
      },
      waitingCard: async (_sessionId, operationId) =>
        this.cards.get(operationId)?.state === 'waiting' && !this.paused.has(operationId),
      idle: async () => this.idle,
      currentFence: () => 1,
      watchJournal: () => () => undefined
    }
  }

  /** The chat takes every waiting card in. */
  takeWaiting(): void {
    for (const card of this.cards.values()) {
      card.state = card.state === 'waiting' ? 'accepted' : card.state
    }
  }

  /** Message ids in the order the agent was handed them, one entry per card it still has. */
  handed(): string[][] {
    return [...this.cards.values()]
      .filter((card) => card.state !== 'withdrawn')
      .map(
        (card) =>
          orchestrationMailNotice(card.body.from)?.messages.map(({ messageId }) => messageId) ?? []
      )
  }
}

function lane(
  db: OrchestrationDb,
  chat: Chat,
  reportItem?: StructuredMailReportItem,
  owner: () => string = () => SESSION,
  options?: {
    mailbox?: string
    conversationPlace?: (sessionId: string, from: AgentMessageSource) => ChatMailPlace | null
  }
) {
  const mailbox = options?.mailbox ?? MAILBOX
  return new OrchestrationStructuredMailboxPointerDelivery({
    ...(reportItem ? { reportItem } : {}),
    ...(options?.conversationPlace ? { conversationPlace: options.conversationPlace } : {}),
    getDb: () => db,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: (handle) =>
      handle === mailbox ? { sessionId: owner(), dispatchId: null } : null,
    mailboxEnded: () => false,
    unresolvedCustody: () => 'elsewhere',
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'peer', agent: null }),
    host: chat.host()
  })
}

/** Let passes finish: fake timers, then a few real event-loop turns (each card yields one). */
async function drain(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  for (let turn = 0; turn < 10; turn++) {
    await new Promise<void>((resolve) => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(0)
  }
}

describe('structured mail: one turn per wake', () => {
  let db: OrchestrationDb
  let chat: Chat
  const send = (subject: string, type: MessageType = 'status', body = subject) =>
    db.messages.insertMessage({ from: 'orca_session_id:peer', to: MAILBOX, subject, body, type }).id
  const itemMail = () =>
    db.messages.insertMessage({
      from: BOT_ITEM_MAIL_SENDER,
      to: MAILBOX,
      subject: 'item changed',
      orcaAuthored: 'item-mail'
    }).id

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    db = new OrchestrationDb(':memory:')
    chat = new Chat()
  })
  afterEach(() => {
    db.close()
    vi.useRealTimers()
  })

  it('folds a burst into one card, oldest first, and every message is read once', async () => {
    const delivery = lane(db, chat)
    const ids = [send('a'), send('b', 'question'), send('c'), send('d', 'escalation'), send('e')]
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([ids])
    expect(ids.map((id) => db.inbox.getMessageById(id)?.read)).toEqual([1, 1, 1, 1, 1])
    const card = [...chat.cards.values()][0]!.body
    expect(card.blocks[0]).toMatchObject({
      text: expect.stringMatching(
        /^\[Orca: 5 messages, oldest first; a later message from the same sender may supersede/
      )
    })
  })

  it('marks coloured mail read once the chat has it', async () => {
    const id = send('tests', 'question', '\u001b[32mpassed\u001b[0m')
    lane(db, chat).deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([[id]])
    expect(db.inbox.getMessageById(id)?.read).toBe(1)
  })

  it('marks all three read when the middle one on a card is coloured', async () => {
    const ids = [send('a'), send('b', 'question', '\u001b[31mfailed\u001b[0m'), send('c')]
    lane(db, chat).deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([ids])
    expect(ids.map((id) => db.inbox.getMessageById(id)?.read)).toEqual([1, 1, 1])
  })

  it('lists an urgent message after the older mail it supersedes in one card', async () => {
    const older = send('Deploy build 42 now')
    const urgent = db.messages.insertMessage({
      from: 'orca_session_id:peer',
      to: MAILBOX,
      subject: 'STOP: do not deploy build 42',
      body: 'STOP',
      priority: 'urgent'
    }).id
    lane(db, chat).deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([[older, urgent]])
    expect([...chat.cards.values()][0]!.body.blocks[0]).toMatchObject({
      text: expect.stringMatching(/oldest first[^]*Deploy build 42 now[^]*STOP: do not deploy/)
    })
  })

  it('a takeover mid-batch leaves the rest to the new owner', async () => {
    let owner = SESSION
    const other = testOrcaSessionId('00000000-0000-4000-8000-000000000002')
    chat.startsTurns = true
    chat.afterSend = () => {
      owner = other
    }
    const delivery = lane(db, chat, undefined, () => owner)
    // Item mail and peer mail stay in separate cards, so the batch has cards to leave to the new owner.
    const ids = [itemMail(), send('peer'), itemMail()]
    chat.idle = false
    delivery.deliverForHandle(MAILBOX)
    await drain()
    const cards = [...chat.cards.values()]
    expect(cards.map((card) => chat.sessions.get(card.operationId))).toEqual([
      SESSION,
      other,
      other
    ])
    expect(chat.handed()).toEqual(ids.map((id) => [id]))
  })

  it.each(['before', 'unjoined', 'after'] as const)(
    'a crash %s the chat admits the card loses and duplicates nothing',
    async (when) => {
      chat.crash = when
      const ids = [send('a', 'question'), send('b'), send('c', 'escalation')]
      lane(db, chat).deliverForHandle(MAILBOX)
      await drain()
      // Restart: a new lane over the same database and chat journal.
      chat.crash = null
      lane(db, chat).deliverForHandle(MAILBOX)
      await drain()
      // Never admitted: each goes again alone. Admitted: the card answers for every message.
      expect(chat.handed()).toEqual(when === 'before' ? ids.map((id) => [id]) : [ids])
      expect(ids.map((id) => db.inbox.getMessageById(id)?.read)).toEqual([1, 1, 1])
      expect(db.structuredMailSends.hasStructuredMailSend(MAILBOX)).toBe(false)
    }
  )

  it('a crash once a queued card is in the journal, before its rows move, keeps it one card', async () => {
    chat.queues = true
    chat.crash = 'unjoined'
    const ids = [send('a', 'question'), send('b'), send('c', 'escalation')]
    lane(db, chat).deliverForHandle(MAILBOX)
    await drain()
    chat.crash = null
    const delivery = lane(db, chat)
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([ids])
    // The chat takes the waiting card: each message is read once, none sent again.
    for (const card of chat.cards.values()) {
      card.state = 'accepted'
    }
    delivery.withdrawStale([MAILBOX])
    await drain()
    expect(chat.handed()).toEqual([ids])
    expect(ids.map((id) => db.inbox.getMessageById(id)?.read)).toEqual([1, 1, 1])
    expect(db.structuredMailSends.hasStructuredMailSend(MAILBOX)).toBe(false)
  })

  it.each([1, 3])(
    'a send of %i in doubt at restart wakes the agent with one pointer, and a pointer in doubt with one more',
    async (count) => {
      const ids = ['a', 'b', 'c'].slice(0, count).map((subject) => send(subject, 'question'))
      const pointer = new RegExp(
        `^You have ${count} orchestration messages? \\(${ids.join(', ')}\\)\\. Run`
      )
      const texts = () =>
        [...chat.cards.values()].map((card) => {
          const [block] = card.body.blocks
          return block?.type === 'text' ? block.text : ''
        })
      // The lane stops before it hears back; on restart the chat can't say whether the agent got it.
      const restartInDoubt = async () => {
        for (const card of chat.cards.values()) {
          card.state = 'unknown'
        }
        const restarted = lane(db, chat)
        restarted.deliverForHandle(MAILBOX)
        await drain()
        return restarted
      }
      chat.crash = 'after'
      lane(db, chat).deliverForHandle(MAILBOX)
      await drain()
      await restartInDoubt()
      expect(chat.handed()).toEqual([ids, ids])
      // The pointer in doubt at the next restart: exactly one more pointer, and that one in doubt too
      // ends there in the same run.
      chat.crash = null
      chat.inDoubt = true
      const restarted = await restartInDoubt()
      expect(chat.handed()).toEqual([ids, ids, ids])
      restarted.deliverForHandle(MAILBOX)
      await drain()
      expect(chat.handed()).toEqual([ids, ids, ids])
      // The content went once; every later card only points at it, and the mail waits for `check`.
      expect(texts().map((text) => pointer.test(text))).toEqual([false, true, true])
      expect(ids.map((id) => db.inbox.getMessageById(id)?.read)).toEqual(ids.map(() => 0))
      expect(db.structuredMailSends.hasStructuredMailSend(MAILBOX)).toBe(false)
    }
  )

  it('a check that takes part of a waiting card sends only the rest again, as one card', async () => {
    chat.queues = true
    const delivery = lane(db, chat)
    const ids = [send('a', 'question'), send('b'), send('c')]
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([ids])
    const [waiting] = [...chat.cards.values()]
    // `orchestration check` reads the middle message before the chat takes the card.
    db.inbox.markAsReadAndDelivered([ids[1]!], { kind: 'shell' })
    expect(delivery.owedNow(SESSION, waiting!.body.from!, db)).toBe('stale')
    delivery.withdrawStale([MAILBOX])
    await drain()
    expect(waiting!.state).toBe('withdrawn')
    expect(chat.handed()).toEqual([[ids[0], ids[2]]])
    // The chat takes the new card: each message is read once, none twice.
    for (const card of chat.cards.values()) {
      card.state = card.state === 'waiting' ? 'accepted' : card.state
    }
    delivery.withdrawStale([MAILBOX])
    await drain()
    expect(ids.map((id) => db.inbox.getMessageById(id)?.read)).toEqual([1, 1, 1])
    expect(db.structuredMailSends.hasStructuredMailSend(MAILBOX)).toBe(false)
  })

  describe('a working chat holds later mail behind its waiting card', () => {
    beforeEach(() => {
      chat.idle = false
      chat.queues = true
    })
    const arrive = async (delivery: ReturnType<typeof lane>, id: string) => {
      delivery.deliverForHandle(MAILBOX)
      await drain()
      return id
    }

    it('a backlog too large for one card goes as its oldest half, in order, never one per message', async () => {
      const delivery = lane(db, chat)
      const first = await arrive(delivery, send('a'))
      const backlog = Array.from({ length: 51 }, (_, i) =>
        send(`r${i}`, 'status', 'x'.repeat(7_000))
      )
      chat.takeWaiting()
      delivery.onJournalActivity(SESSION)
      await drain()
      // A page of 50 fits no card; its oldest 25 do. The other 25 stay unread, ahead of the 51st.
      expect(chat.handed()).toEqual([[first], backlog.slice(0, 25)])
      expect(backlog.slice(25).map((id) => db.inbox.getMessageById(id)?.delivered_at)).toEqual(
        Array.from({ length: 26 }, () => null)
      )
      chat.takeWaiting()
      delivery.onJournalActivity(SESSION)
      await drain()
      expect(chat.handed()).toEqual([[first], backlog.slice(0, 25), backlog.slice(25)])
    })
  })
})
