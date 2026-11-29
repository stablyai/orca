// A chat's queued mail goes as one card per pass, against the real database: nothing lost, nothing
// twice, oldest first, and mail that needs action never waits for the burst window.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import type { MessageType } from '../../db/orchestration-records'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { orchestrationMailNotice } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { StructuredMailboxPointerHost } from './structured-mailbox-pointer-host-contract'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'
import { STRUCTURED_MAIL_COALESCE_MS } from '../structured-mail/structured-mail-coalesce'

const SESSION = '00000000-0000-4000-8000-000000000001'
const MAILBOX = `orca_session_id:${SESSION}`

type Card = { operationId: string; body: AgentJournalMessageItem }

/** The chat's journal: cards it admitted, by operation id. Survives a restart of the lane. */
class Chat {
  cards = new Map<string, Card>()
  idle = true
  /** A crash inside the send: 'before' admission, or 'after' it, before the lane hears back. */
  crash: 'before' | 'after' | null = null

  host(): StructuredMailboxPointerHost {
    const observe = (operationId: string) =>
      this.cards.has(operationId) ? ({ kind: 'accepted' } as const) : ({ kind: 'absent' } as const)
    return {
      send: async (input) => {
        if (this.crash === 'before') {
          return new Promise(() => undefined)
        }
        if (!input.stillOwed()) {
          return { kind: 'obsolete' }
        }
        if (!this.cards.has(input.operationId)) {
          this.cards.set(input.operationId, { operationId: input.operationId, body: input.body })
        }
        if (this.crash === 'after') {
          return new Promise(() => undefined)
        }
        return { kind: 'sent', state: 'accepted' }
      },
      observe: async (_sessionId, operationId) => observe(operationId),
      observeMail: async (attempt) => ({
        epoch: '',
        state: observe(attempt.operation_id),
        body: this.cards.get(attempt.operation_id)?.body ?? null,
        withdrawal: 'unknown'
      }),
      wakeQueue: () => undefined,
      withdraw: async () => ({ kind: 'withdrawn' }),
      idle: async () => this.idle,
      currentFence: () => 1,
      watchJournal: () => () => undefined
    }
  }

  /** Message ids in the order the agent was handed them, one entry per card. */
  handed(): string[][] {
    return [...this.cards.values()].map(
      (card) =>
        orchestrationMailNotice(card.body.from)?.messages.map(({ messageId }) => messageId) ?? []
    )
  }
}

function lane(db: OrchestrationDb, chat: Chat) {
  return new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => db,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: (handle) =>
      handle === MAILBOX ? { sessionId: SESSION, dispatchId: null } : null,
    mailboxEnded: () => false,
    unresolvedCustody: () => 'elsewhere',
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'peer', agent: null }),
    host: chat.host()
  })
}

async function drain(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
}

describe('structured mail: one turn per wake', () => {
  let db: OrchestrationDb
  let chat: Chat
  const send = (subject: string, type: MessageType = 'status') =>
    db.insertMessage({ from: 'orca_session_id:peer', to: MAILBOX, subject, body: subject, type }).id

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
      text: expect.stringMatching(/^\[Orca: 5 messages, oldest first; later ones may supersede/)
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
    await vi.advanceTimersByTimeAsync(STRUCTURED_MAIL_COALESCE_MS)
    expect(chat.handed()).toEqual([[fyi, question]])
  })

  it('an FYI alone starts the idle chat after the window; a working chat gets it at once', async () => {
    const delivery = lane(db, chat)
    const fyi = send('fyi')
    delivery.deliverForHandle(MAILBOX)
    await vi.advanceTimersByTimeAsync(STRUCTURED_MAIL_COALESCE_MS - 1)
    expect(chat.handed()).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(chat.handed()).toEqual([[fyi]])

    chat.idle = false
    const later = send('fyi 2')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    expect(chat.handed()).toEqual([[fyi], [later]])
  })

  it.each(['before', 'after'] as const)(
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
      expect(chat.handed()).toEqual([ids])
      expect(ids.map((id) => db.getMessageById(id)?.read)).toEqual([1, 1, 1])
      expect(db.hasStructuredMailSend(MAILBOX)).toBe(false)
    }
  )
})
