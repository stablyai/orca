// Mail held behind a working chat's waiting card costs no read of the mail it holds and no card; the
// handover takes it folded, each member rendered once unless a page must shrink to fit one card.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { orchestrationMailNotice } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/items/bot-item-mail-sender'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'

const SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000001')
const MAILBOX = `orca_session_id:${SESSION}`

describe('working-chat mail hold performance contract', () => {
  let db: OrchestrationDb
  // Operation id -> whether the card still waits in the chat's queue.
  let cards: Map<string, boolean>
  let delivery: OrchestrationStructuredMailboxPointerDelivery<never>
  // Report-item reads by message id; when slow, each finishes a turn after the one before it.
  let reads: Map<string, number>
  let slowReads: boolean
  let idleReads: number
  let writing: boolean
  let marks: unknown[]
  // Mail each selection read, by message id.
  let selected: string[]

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    db = new OrchestrationDb(':memory:')
    cards = new Map()
    reads = new Map()
    slowReads = false
    idleReads = 0
    writing = false
    marks = []
    selected = []
    delivery = new OrchestrationStructuredMailboxPointerDelivery({
      getDb: () => db,
      getMessageWaiters: () => undefined,
      resolveStructuredTarget: (handle) =>
        handle === MAILBOX ? { sessionId: SESSION, dispatchId: null } : null,
      mailboxEnded: () => false,
      unresolvedCustody: () => 'elsewhere',
      getCliCommand: () => 'orca',
      senderSnapshot: () => ({ name: 'peer', agent: null }),
      reportItem: async (_db, message) => {
        const turns = slowReads ? reads.size : 0
        reads.set(message.id, (reads.get(message.id) ?? 0) + 1)
        for (let turn = 0; turn < turns; turn++) {
          await new Promise<void>((resolve) => setImmediate(resolve))
        }
        return null
      },
      host: {
        send: async (input) => {
          cards.set(input.operationId, true)
          marks.push(orchestrationMailNotice(input.body.from)?.messages[0]?.urgent)
          input.admitted?.()
          return { kind: 'queued' }
        },
        observe: async (_sessionId, operationId) => ({
          kind: cards.get(operationId) ? 'waiting' : 'accepted'
        }),
        observeMail: async (attempt) => ({
          epoch: 'epoch-1',
          state: { kind: cards.get(attempt.operation_id) ? 'waiting' : 'accepted' },
          body: null,
          withdrawal: 'unknown'
        }),
        wakeQueue: () => undefined,
        withdraw: async () => ({ kind: 'accepted' }),
        waitingCard: async (_sessionId, operationId) => cards.get(operationId) === true,
        idle: async () => {
          idleReads++
          return false
        },
        writingAnswer: () => writing,
        narrowBatch: (_sessionId, messages) => {
          selected.push(...messages.map(({ id }) => id))
          return { messages, ended: [] }
        },
        currentFence: () => 1,
        watchJournal: () => () => undefined
      }
    })
  })
  afterEach(() => {
    db.close()
    vi.useRealTimers()
  })

  const send = (subject: string, body = subject) =>
    db.insertMessage({ from: 'orca_session_id:peer', to: MAILBOX, subject, body }).id
  const drain = async () => {
    for (let turn = 0; turn < 10; turn++) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(0)
    }
  }
  /** The chat takes its waiting card in, and its journal edge redrives the mailbox. */
  const handOver = async () => {
    for (const operationId of cards.keys()) {
      cards.set(operationId, false)
    }
    delivery.onJournalActivity(SESSION)
    await drain()
  }

  it('500 arrivals behind a waiting card read none of the mail they hold, then go 50 to a card', async () => {
    const first = send('first')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    // The chat read once for the burst wait (a lone message has no mode to choose), once to hold.
    expect(idleReads).toBe(2)
    selected = []
    const lookups = vi.spyOn(db, 'getBotRequest')
    const held: string[] = []
    for (let index = 0; index < 500; index++) {
      held.push(send(`r${index}`))
      delivery.deliverForHandle(MAILBOX)
      await drain()
    }
    expect(selected).toEqual([])
    expect(lookups).not.toHaveBeenCalled()
    expect(cards.size).toBe(1)
    for (let edge = 0; edge < 10; edge++) {
      await handOver()
    }
    // One card per selection page, every member rendered once.
    expect(cards.size).toBe(11)
    expect(new Set(selected)).toEqual(new Set([first, ...held]))
    expect(lookups).toHaveBeenCalledTimes(500)
  })

  it('a page too large for one card renders 75 members to fit its oldest 25', async () => {
    send('first')
    delivery.deliverForHandle(MAILBOX)
    await drain()
    for (let index = 0; index < 50; index++) {
      send(`r${index}`, 'x'.repeat(7_000))
    }
    const lookups = vi.spyOn(db, 'getBotRequest')
    await handOver()
    // The 50 that did not fit, then the 25 that did. An idle chat on main also read 100 for this
    // page (the failed fold, then one card per message); a working chat read 50 for 50 cards.
    expect(lookups).toHaveBeenCalledTimes(75)
    expect(cards.size).toBe(2)
    await handOver()
    expect(lookups).toHaveBeenCalledTimes(100)
    expect(cards.size).toBe(3)
  })

  it('guidance read late is read once per message, and what waited behind a solo card folds', async () => {
    slowReads = true
    const item = db.insertMessage({
      from: BOT_ITEM_MAIL_SENDER,
      to: MAILBOX,
      subject: 'item changed',
      orcaAuthored: 'item-mail'
    }).id
    const later = [send('a'), send('b'), send('c')]
    delivery.deliverForHandle(MAILBOX)
    await drain()
    // The item's own card, queued: nothing behind it is read until it is handed over.
    expect(cards.size).toBe(1)
    expect([...reads.keys()]).toEqual([item])
    await handOver()
    expect(cards.size).toBe(2)
    expect(later.map((id) => db.getMessageById(id)?.delivered_at != null)).toEqual([
      true,
      true,
      true
    ])
    expect([...reads.values()]).toEqual([1, 1, 1, 1])
  })

  it('only urgent mail passes the waiting card while Codex writes its answer, marked', async () => {
    writing = true
    const urgent = [{ type: 'question' }, { type: 'escalation' }, { priority: 'urgent' }] as const
    for (const kind of [{}, ...urgent, { type: 'worker_done' as const }, {}]) {
      db.insertMessage({ from: 'term_a', to: MAILBOX, subject: 'x', ...kind })
      delivery.deliverForHandle(MAILBOX)
      await drain()
      // The chat takes each urgent card at once; the first card still waits.
      ;[...cards.keys()].slice(1).forEach((id) => cards.set(id, false))
    }
    expect(marks).toEqual([undefined, true, true, true])
  })
})
