// A chat's queued mail goes as one card per pass, against the real database: nothing lost, nothing
// twice, oldest first, and mail that needs action never waits for the burst window.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import type { MessageType } from '../../db/orchestration-records'
import { pendingMailAnswer } from '../../../../native-chat/agent-session-journal/journal-domain-mail-observation'
import type { StructuredSendAnswer } from '../../../../native-chat/agent-session-journal/journal-mail-observation'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  orchestrationMailNotice,
  type AgentMessageSource
} from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { ChatMailPlace } from '../../../../../shared/connectors/external-conversation-link'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { isConversationReport } from '../../../../external-conversations/external-conversation-turn-opener'
import type {
  StructuredMailboxPointerHost,
  StructuredMailReportItem
} from './structured-mailbox-pointer-host-contract'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/bot-item-mail-sender'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'
import { STRUCTURED_MAIL_COALESCE_MS } from '../structured-mail/structured-mail-coalesce'
import { StructuredMailOverdue } from '../structured-mail/structured-mail-overdue'
import { ORCHESTRATION_READINESS_TIMEOUT_MS } from '../../../../../shared/orchestration/orchestration-timing-budgets'
import { structuredMailMessage } from '../structured-mail/structured-mail-source'
import {
  observeStructuredMailAttempt,
  settleStructuredMailAttempt
} from '../structured-mail/structured-mail-custody'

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

/** An older build's restart: it settles each reservation on its own and resends each message alone
 *  under its reservation's id. */
async function olderBuild(db: OrchestrationDb, chat: Chat): Promise<void> {
  const host = chat.host()
  for (const row of db.getStructuredMailSends(MAILBOX)) {
    const owed = () => 'owed' as const
    const decision = settleStructuredMailAttempt(
      db,
      row,
      await observeStructuredMailAttempt(host, row),
      owed
    )
    const message = db.getMessageById(row.message_id)
    if (decision.resend && message) {
      const { body } = structuredMailMessage({
        db,
        mailboxHandle: MAILBOX,
        dispatchId: null,
        message,
        cliCommand: 'orca',
        senderSnapshot: () => ({ name: 'peer', agent: null }),
        followUp: undefined,
        sessionId: SESSION
      })
      const sent = { sessionId: SESSION, dispatchId: null, expectedRuntimeFence: 1 }
      await host.send({ ...sent, operationId: row.operation_id, body, stillOwed: () => true })
      settleStructuredMailAttempt(db, row, await observeStructuredMailAttempt(host, row), owed)
    }
  }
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
    db.insertMessage({ from: 'orca_session_id:peer', to: MAILBOX, subject, body, type }).id
  const itemMail = () =>
    db.insertMessage({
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
    expect(ids.map((id) => db.getMessageById(id)?.read)).toEqual([1, 1, 1, 1, 1])
    const card = [...chat.cards.values()][0]!.body
    expect(card.blocks[0]).toMatchObject({
      text: expect.stringMatching(
        /^\[Orca: 5 messages, oldest first; a later message from the same sender may supersede/
      )
    })
  })

  it('an FYI to an idle chat waits for its burst; an action message right after starts it at once', async () => {
    const delivery = lane(db, chat)
    const fyi = send('fyi')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([])
    const question = send('need an answer', 'question')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([[fyi, question]])
    // The deferral's own timer then finds nothing left to send.
    await drain(STRUCTURED_MAIL_COALESCE_MS)
    expect(chat.handed()).toEqual([[fyi, question]])
  })

  it('an FYI alone starts the idle chat after the window; a working chat gets it at once', async () => {
    const delivery = lane(db, chat)
    const fyi = send('fyi')
    delivery.deliverForHandle(MAILBOX)
    await drain(STRUCTURED_MAIL_COALESCE_MS - 1)
    expect(chat.handed()).toEqual([])
    await drain(1)
    expect(chat.handed()).toEqual([[fyi]])

    chat.idle = false
    const later = send('fyi 2')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([[fyi], [later]])
  })

  it('a working chat gets the ready messages as one card', async () => {
    chat.idle = false
    const delivery = lane(db, chat)
    const ids = [send('a', 'question'), send('b'), send('c')]
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([ids])
  })

  it('a card that starts a turn is followed by one queued card; the rest waits for its handover', async () => {
    chat.startsTurns = true
    chat.afterSend = () => {
      chat.queues = true
    }
    const delivery = lane(db, chat)
    const item = itemMail()
    const ids = [item, send('b', 'question'), send('c')]
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([[item], [ids[1]]])
    expect(db.getMessageById(ids[2]!)?.delivered_at).toBeNull()
    chat.takeWaiting()
    delivery.onJournalActivity(SESSION)
    await drain()
    expect(chat.handed()).toEqual([[item], [ids[1]], [ids[2]]])
  })

  it("a question goes at once though a later message's item read stalls", async () => {
    let slow = ''
    const delivery = lane(db, chat, async (_db, message) =>
      message.id === slow ? new Promise(() => undefined) : null
    )
    const question = send('q', 'question')
    slow = send('report', 'escalation')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()[0]).toEqual([question])
  })

  it.each([
    ['idle', true],
    ['working', false]
  ])('behind an FYI, a question never waits on a later read (%s chat)', async (_name, idle) => {
    chat.idle = idle
    let slow = ''
    const delivery = lane(db, chat, async (_db, message) =>
      message.id === slow ? new Promise(() => undefined) : null
    )
    const fyi = send('fyi')
    const question = send('q', 'question')
    slow = send('report', 'escalation')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([[fyi, question]])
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

  it('a report whose item read takes a moment still joins the FYI it follows', async () => {
    let report = ''
    let answer: (item: null) => void = () => undefined
    const item = new Promise<null>((resolve) => {
      answer = resolve
    })
    const delivery = lane(db, chat, (_db, message) =>
      message.id === report ? item : Promise.resolve(null)
    )
    const fyi = send('fyi')
    report = send('done', 'escalation')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    // The FYI waits for the report's guidance, as the report's own card would.
    expect(chat.handed()).toEqual([])
    answer(null)
    await drain()
    expect(chat.handed()).toEqual([[fyi, report]])
  })

  it('a chat that starts working during the window gets the waiting FYIs at once', async () => {
    const delivery = lane(db, chat)
    const first = send('fyi 1')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([])
    // A person starts a turn; the next FYI's pass must not keep waiting.
    chat.idle = false
    const second = send('fyi 2')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    // A working chat takes them in at its next step, as one card.
    expect(chat.handed()).toEqual([[first, second]])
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
      expect(ids.map((id) => db.getMessageById(id)?.read)).toEqual([1, 1, 1])
      expect(db.hasStructuredMailSend(MAILBOX)).toBe(false)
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
    expect(ids.map((id) => db.getMessageById(id)?.read)).toEqual([1, 1, 1])
    expect(db.hasStructuredMailSend(MAILBOX)).toBe(false)
  })

  it.each(['before', 'after'] as const)(
    'a crash %s the chat admits a card, then an older build, delivers each message once',
    async (when) => {
      chat.crash = when
      const ids = [send('a', 'question'), send('b'), send('c', 'escalation')]
      lane(db, chat).deliverForHandle(MAILBOX)
      await drain()
      chat.crash = null
      await olderBuild(db, chat)
      // An older build resends in its own row order; what counts is each message once, and read.
      expect(chat.handed().flat().toSorted()).toEqual(ids.toSorted())
      expect(ids.map((id) => db.getMessageById(id)?.read)).toEqual([1, 1, 1])
      expect(db.hasStructuredMailSend(MAILBOX)).toBe(false)
    }
  )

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
      expect(ids.map((id) => db.getMessageById(id)?.read)).toEqual(ids.map(() => 0))
      expect(db.hasStructuredMailSend(MAILBOX)).toBe(false)
    }
  )

  it('a card its own send answers in doubt points the agent at its mail, once more, then stops', async () => {
    chat.inDoubt = true
    const ids = [send('a', 'question'), send('b')]
    lane(db, chat).deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([ids, ids, ids])
    const [whole, ...pointers] = [...chat.cards.values()].map((card) => {
      const [block] = card.body.blocks
      return block?.type === 'text' ? block.text : ''
    })
    expect(whole).toContain('[Orca: 2 messages')
    for (const text of pointers) {
      expect(text).toMatch(/^You have 2 orchestration messages \(.*\)\. Run/)
    }
    expect(ids.map((id) => db.getMessageById(id)?.read)).toEqual([0, 0])
  })

  it.each([
    ['handed over with no answer, gets one pointer once overdue', 'handing-over', 2],
    ['still queued (a restart holds it), is left to wait', 'waiting', 1]
  ] as const)('a card an idle chat holds after a restart, %s', async (_name, state, cards) => {
    chat.queues = true
    const ids = [send('a', 'question'), send('b')]
    lane(db, chat).deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([ids])
    // Restart: nothing runs, the card stays where it is, and later sends go at once.
    chat.queues = false
    for (const card of chat.cards.values()) {
      card.state = state
    }
    lane(db, chat).deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([ids])
    await drain(ORCHESTRATION_READINESS_TIMEOUT_MS)
    await drain(3 * ORCHESTRATION_READINESS_TIMEOUT_MS)
    expect(chat.handed()).toHaveLength(cards)
    if (cards === 2) {
      const [, pointer] = [...chat.cards.values()]
      const [block] = pointer!.body.blocks
      expect(block?.type === 'text' && block.text).toMatch(/^You have 2 orchestration messages /)
    }
    expect(ids.map((id) => db.getMessageById(id)?.read)).toEqual([0, 0])
  })

  it('a handoff left unanswered is timed per journal epoch: a newer epoch restarts its clock', async () => {
    chat.queues = true
    const ids = [send('a', 'question'), send('b')]
    lane(db, chat).deliverForHandle(MAILBOX)
    await drain()
    chat.queues = false
    for (const card of chat.cards.values()) {
      card.state = 'handing-over'
    }
    const delivery = lane(db, chat)
    delivery.deliverForHandle(MAILBOX)
    await drain()
    await drain(ORCHESTRATION_READINESS_TIMEOUT_MS / 2)
    // Read again in a newer epoch halfway through: what the earlier epoch saw can't make it overdue.
    chat.epoch = 'epoch-2'
    delivery.withdrawStale([MAILBOX])
    await drain()
    await drain(ORCHESTRATION_READINESS_TIMEOUT_MS / 2)
    expect(chat.handed()).toEqual([ids])
    await drain(ORCHESTRATION_READINESS_TIMEOUT_MS / 2)
    expect(chat.handed()).toEqual([ids, ids])
  })

  it('only a pending dispatch whose handover was recorded counts as handing over', () => {
    // Held (admitted, never handed over): the card waits its turn, and the guard never looks at it.
    expect(pendingMailAnswer({})).toEqual({ kind: 'waiting' })
    expect(pendingMailAnswer({ handedOverAt: 1 })).toEqual({ kind: 'waiting', handingOver: true })
  })

  it('a newer attempt for the same message is timed on its own', () => {
    const overdue = new StructuredMailOverdue(() => undefined)
    const attempt = (operation_id: string) => ({
      mailbox_handle: MAILBOX,
      message_id: 'msg_a',
      session_id: SESSION,
      operation_id,
      minted_at_ms: 0
    })
    expect(overdue.overdue(attempt('op-1'), 'epoch-1', true, 0)).toBe(false)
    const later = ORCHESTRATION_READINESS_TIMEOUT_MS
    expect(overdue.overdue(attempt('op-2'), 'epoch-1', true, later)).toBe(false)
    expect(overdue.overdue(attempt('op-1'), 'epoch-1', true, later)).toBe(true)
    expect(overdue.overdue(attempt('op-2'), 'epoch-1', true, 2 * later)).toBe(true)
    overdue.forget(MAILBOX)
  })

  it('a check that takes part of a waiting card sends only the rest again, as one card', async () => {
    chat.queues = true
    const delivery = lane(db, chat)
    const ids = [send('a', 'question'), send('b'), send('c')]
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([ids])
    const [waiting] = [...chat.cards.values()]
    // `orchestration check` reads the middle message before the chat takes the card.
    db.markAsReadAndDelivered([ids[1]!], { kind: 'shell' })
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
    expect(ids.map((id) => db.getMessageById(id)?.read)).toEqual([1, 1, 1])
    expect(db.hasStructuredMailSend(MAILBOX)).toBe(false)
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

    it('folds what arrives meanwhile into one card once the waiting card is handed over', async () => {
      const delivery = lane(db, chat)
      const first = await arrive(delivery, send('a'))
      const reads = vi.spyOn(db, 'getUndeliveredUnreadMessages')
      const later = [
        await arrive(delivery, send('b')),
        await arrive(delivery, send('c', 'question')),
        await arrive(delivery, send('d'))
      ]
      expect(chat.handed()).toEqual([[first]])
      expect(later.map((id) => db.getMessageById(id)?.delivered_at)).toEqual([null, null, null])
      // A held arrival reads escalations alone, by their own index, never the mail it holds.
      expect(reads.mock.calls.filter(([, types]) => types === undefined)).toHaveLength(0)
      chat.takeWaiting()
      delivery.onJournalActivity(SESSION)
      await drain()
      expect(chat.handed()).toEqual([[first], later])
    })

    it('an escalation goes at once past many held messages, as its own card', async () => {
      const delivery = lane(db, chat)
      const first = await arrive(delivery, send('a'))
      const held = Array.from({ length: 51 }, (_, index) => send(`fyi ${index}`))
      const escalation = await arrive(delivery, send('blocked', 'escalation'))
      expect(chat.handed()).toEqual([[first], [escalation]])
      chat.takeWaiting()
      delivery.onJournalActivity(SESSION)
      await drain()
      // The escalation's card holds nothing: the held mail goes as soon as the first card is taken.
      expect(chat.handed().slice(2).flat()).toEqual(held.slice(0, 50))
    })

    it.each(['paused', 'returned'] as const)('a %s card holds nothing', async (how) => {
      const delivery = lane(db, chat)
      const first = await arrive(delivery, send('a'))
      const [card] = [...chat.cards.values()]
      if (how === 'paused') {
        chat.paused.add(card!.operationId)
      } else {
        card!.state = 'unknown'
      }
      const later = await arrive(delivery, send('b'))
      expect(chat.handed()).toEqual([[first], [later]])
    })

    it('a chat that reads idle, as a restart-paused queue does, holds nothing', async () => {
      const delivery = lane(db, chat)
      const first = await arrive(delivery, send('a', 'question'))
      chat.idle = true
      const later = await arrive(delivery, send('b', 'question'))
      expect(chat.handed()).toEqual([[first], [later]])
    })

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
      expect(backlog.slice(25).map((id) => db.getMessageById(id)?.delivered_at)).toEqual(
        Array.from({ length: 26 }, () => null)
      )
      chat.takeWaiting()
      delivery.onJournalActivity(SESSION)
      await drain()
      expect(chat.handed()).toEqual([[first], backlog.slice(0, 25), backlog.slice(25)])
    })

    it('a coordinator steering its worker still sends one card per message', async () => {
      const mailbox = 'dispatch:ctx_steering'
      chat.queues = false
      const delivery = lane(db, chat, undefined, undefined, { mailbox })
      const ids = ['a', 'b', 'c'].map(
        (subject) =>
          db.insertMessage({ from: 'orca_session_id:peer', to: mailbox, subject, body: subject }).id
      )
      delivery.deliverForHandle(mailbox)
      await drain()
      expect(chat.handed()).toEqual(ids.map((id) => [id]))
    })

    it('after a restart, or once the lane forgets the chat, it finds its waiting card again', async () => {
      const first = await arrive(lane(db, chat), send('a'))
      const delivery = lane(db, chat)
      const held = [await arrive(delivery, send('b')), await arrive(delivery, send('c'))]
      expect(chat.handed()).toEqual([[first]])
      delivery.forgetSession(SESSION)
      held.push(await arrive(delivery, send('d')))
      expect(chat.handed()).toEqual([[first]])
      chat.takeWaiting()
      delivery.onJournalActivity(SESSION)
      await drain()
      expect(chat.handed()).toEqual([[first], held])
    })
  })

  describe('already-offered pointer batches on a bound conversation', () => {
    const boundPlace = (_sessionId: string, from: AgentMessageSource): ChatMailPlace => ({
      place: 'Slack #ops',
      answersThere: isConversationReport({ kind: 'message', role: 'user', blocks: [], from })
    })

    function setupRunMail(audienceOrder: readonly ('connector' | 'orca')[]): {
      mailbox: string
      ids: string[]
    } {
      const run = db.createRun({
        objective: 'linked thread work',
        coordinatorHandle: MAILBOX,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: SESSION
      })
      const mailbox = `run:${run.id}`
      const ids = audienceOrder.map((audience, index) => {
        const task = db.createTask({ runId: run.id, spec: `work ${index}` })
        const dispatch = db.createDispatchContext({
          taskId: task.id,
          assigneeHandle: `term_worker_${index}`,
          creator: {
            kind: 'terminal',
            handle: MAILBOX,
            ...(audience === 'connector' ? { turnSource: 'connector' as const } : {})
          },
          maxDepth: Number.MAX_SAFE_INTEGER
        })
        const message = db.insertMessage({
          runId: run.id,
          from: `term_worker_${index}`,
          to: mailbox,
          subject: `${audience} report ${index}`,
          body: `secret-body-${index}`,
          type: 'escalation',
          senderDispatchId: dispatch.id
        })
        db.db
          .prepare('UPDATE messages SET whole_offer_operation_id = ? WHERE id = ?')
          .run(`op-prior-whole-${index}`, message.id)
        return message.id
      })
      return { mailbox, ids }
    }

    it.each([
      ['connector then orca', ['connector', 'orca'] as const, [true, false]],
      ['orca then connector', ['orca', 'connector'] as const, [false, true]]
    ])(
      'splits mixed-audience already-offered pointer batches (%s) so linked replies stay routed',
      async (_label, order, expectedReports) => {
        const { mailbox, ids } = setupRunMail(order)
        const delivery = lane(db, chat, undefined, () => SESSION, {
          mailbox,
          conversationPlace: boundPlace
        })
        delivery.deliverForHandle(mailbox)
        await drain()

        expect(chat.handed()).toEqual(ids.map((id) => [id]))
        const cards = [...chat.cards.values()]
        expect(cards.map((card) => isConversationReport(card.body))).toEqual(expectedReports)
        for (const [index, card] of cards.entries()) {
          const [block] = card.body.blocks
          const text = block?.type === 'text' ? block.text : ''
          expect(text).toMatch(/^You have 1 orchestration message \(.*\)\. Run/)
          expect(text).not.toContain(`secret-body-${index}`)
          expect(db.getMessageById(ids[index]!)?.read).toBe(0)
          expect(db.getMessageById(ids[index]!)?.whole_offer_operation_id).toBe(
            `op-prior-whole-${index}`
          )
        }
      }
    )

    it.each([
      ['all connector', ['connector', 'connector'] as const, true],
      ['all orca', ['orca', 'orca'] as const, false]
    ])(
      'still folds same-audience already-offered pointer batches (%s) on a bound chat',
      async (_label, order, expectedReport) => {
        const { mailbox, ids } = setupRunMail(order)
        const delivery = lane(db, chat, undefined, () => SESSION, {
          mailbox,
          conversationPlace: boundPlace
        })
        delivery.deliverForHandle(mailbox)
        await drain()

        expect(chat.handed()).toEqual([ids])
        const [card] = [...chat.cards.values()]
        expect(isConversationReport(card!.body)).toBe(expectedReport)
        const [block] = card!.body.blocks
        expect(block?.type === 'text' && block.text).toMatch(
          /^You have 2 orchestration messages \(.*\)\. Run/
        )
      }
    )

    it('still folds mixed-audience already-offered pointer batches on an unbound chat', async () => {
      const { mailbox, ids } = setupRunMail(['connector', 'orca'])
      const delivery = lane(db, chat, undefined, () => SESSION, {
        mailbox,
        conversationPlace: () => null
      })
      delivery.deliverForHandle(mailbox)
      await drain()

      expect(chat.handed()).toEqual([ids])
    })

    it('splits a resent mixed-audience folded pointer card once the chat is bound, without upgrading to whole', async () => {
      const { mailbox, ids } = setupRunMail(['connector', 'orca'])
      let bound = false
      const delivery = lane(db, chat, undefined, () => SESSION, {
        mailbox,
        conversationPlace: (sessionId, from) => (bound ? boundPlace(sessionId, from) : null)
      })
      // Unbound initial pass admits one folded pointer card under one operation id for both rows.
      chat.queues = true
      delivery.deliverForHandle(mailbox)
      await drain()
      expect(chat.handed()).toEqual([ids])
      const [initial] = [...chat.cards.values()]
      expect(db.getStructuredMailSends(mailbox).map((row) => row.operation_id)).toEqual([
        initial!.operationId,
        initial!.operationId
      ])

      // Chat becomes bound before the queued folded card is rejected + recovered and resent via `again`.
      bound = true
      chat.queues = false
      initial!.state = 'rejected-recovered'
      delivery.withdrawStale([mailbox])
      await drain()

      const resent = [...chat.cards.values()].filter((card) => card.state !== 'rejected-recovered')
      expect(
        resent.map(
          (card) =>
            orchestrationMailNotice(card.body.from)?.messages.map(({ messageId }) => messageId) ??
            []
        )
      ).toEqual(ids.map((id) => [id]))
      expect(resent.map((card) => isConversationReport(card.body))).toEqual([true, false])
      for (const [index, card] of resent.entries()) {
        const [block] = card.body.blocks
        const text = block?.type === 'text' ? block.text : ''
        expect(text).toMatch(/^You have 1 orchestration message \(.*\)\. Run/)
        expect(text).not.toContain(`secret-body-${index}`)
        expect(db.getMessageById(ids[index]!)?.whole_offer_operation_id).toBe(
          `op-prior-whole-${index}`
        )
      }
    })
  })
})
