// Exercise configured wake windows independently of the ordinary two-second FYI burst.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { orchestrationMailNotice } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { readBotMailboxWakePolicy } from '../../db/bot-requests/bot-mailbox-wake-policy'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import type { MessageType } from '../../db/orchestration-records'
import { MailboxWakeScheduler } from '../mailbox-wake-scheduler'
import { StructuredMailBurstWait } from '../structured-mail/structured-mail-coalesce'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'

const SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000001')
const MAILBOX = `orca_session_id:${SESSION}`

describe('structured mail: configured mailbox wake policy', () => {
  let db: OrchestrationDb
  let wakeScheduler: MailboxWakeScheduler
  let delivery: OrchestrationStructuredMailboxPointerDelivery<never>
  let cards: string[][]
  let idle: boolean

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    db = new OrchestrationDb(':memory:')
    db.recordBotConversationActsFor(
      SESSION,
      { actsFor: [] },
      { wakeEvery: 3, wakeDeadlineMs: 60_000 }
    )
    cards = []
    idle = true
    wakeScheduler = new MailboxWakeScheduler({
      policyFor: (handle) =>
        handle === MAILBOX ? readBotMailboxWakePolicy(db, SESSION) : undefined,
      redrive: (handle) => delivery.deliverRestoredForHandle(handle)
    })
    delivery = new OrchestrationStructuredMailboxPointerDelivery<never>({
      wakeScheduler,
      getDb: () => db,
      getMessageWaiters: () => undefined,
      resolveStructuredTarget: (handle) =>
        handle === MAILBOX ? { sessionId: SESSION, dispatchId: null } : null,
      mailboxEnded: () => false,
      unresolvedCustody: () => 'elsewhere',
      getCliCommand: () => 'orca',
      senderSnapshot: () => ({ name: 'peer', agent: null }),
      host: {
        idle: async () => idle,
        currentFence: () => 1,
        send: async (input) => {
          if (!input.stillOwed()) {
            return { kind: 'obsolete' }
          }
          input.admitted?.()
          cards.push(
            orchestrationMailNotice(input.body.from)?.messages.map((m) => m.messageId) ?? []
          )
          return { kind: 'sent', state: 'accepted' }
        },
        observe: async () => ({ kind: 'accepted' }),
        observeMail: async () => ({
          epoch: 'epoch-1',
          state: { kind: 'accepted' },
          body: null,
          withdrawal: 'unknown'
        }),
        wakeQueue: () => undefined,
        withdraw: async () => ({ kind: 'accepted' }),
        watchJournal: () => () => undefined
      }
    })
  })

  afterEach(() => {
    wakeScheduler.clear()
    db.close()
    vi.useRealTimers()
  })

  function post(subject: string, type: MessageType = 'status') {
    const { id } = db.insertMessage({
      from: 'orca_session_id:peer',
      to: MAILBOX,
      subject,
      body: subject,
      type
    })
    // SQLite's clock is real, the deadline clock above is virtual.
    db.db
      .prepare('UPDATE messages SET created_at = ? WHERE id = ?')
      .run(new Date().toISOString(), id)
    delivery.deliverForHandle(MAILBOX)
    return id
  }

  async function drain(ms = 0): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms)
    await delivery.afterPass(MAILBOX, async () => undefined)
  }

  it('uses the current pass idle result, even when false, and only probes for a missing result', async () => {
    const probe = vi.fn(async () => true)
    const burst = new StructuredMailBurstWait(
      { wakeScheduler, host: { idle: probe } },
      () => undefined
    )
    const message = db.insertMessage({
      from: 'orca_session_id:peer',
      to: MAILBOX,
      subject: 'FYI',
      body: 'FYI',
      type: 'status'
    })
    db.db
      .prepare('UPDATE messages SET created_at = ? WHERE id = ?')
      .run(new Date().toISOString(), message.id)
    const batch = [db.getMessageById(message.id)!]
    expect(await burst.waits(db, MAILBOX, SESSION, batch, false)).toBe(false)
    expect(await burst.waits(db, MAILBOX, SESSION, batch, true)).toBe(true)
    expect(probe).not.toHaveBeenCalled()
    expect(await burst.waits(db, MAILBOX, SESSION, batch)).toBe(true)
    expect(probe).toHaveBeenCalledOnce()
  })

  it('counts only pending bot mail and folds three routine arrivals into one idle turn', async () => {
    const a = post('first')
    await drain(10_000)
    const b = post('second')
    await drain(10_000)
    expect(cards).toEqual([])
    const c = post('third')
    await drain()
    expect(cards).toEqual([[a, b, c]])
    await drain(60_000)
    expect(cards).toEqual([[a, b, c]])
  })

  it('keeps the first deadline even when a check reads just the first pending row', async () => {
    const a = post('first')
    await drain(10_000)
    const b = post('second')
    await drain(10_000)
    db.markAsRead([a], { kind: 'orca' })
    delivery.deliverForHandle(MAILBOX)
    await drain(39_999)
    expect(cards).toEqual([])
    await drain(1)
    expect(cards).toEqual([[b]])
  })

  it('releases a pending batch when the timer expires despite a wall clock adjustment', async () => {
    const a = post('first')
    await drain(10_000)
    vi.setSystemTime(Date.now() - 5_000)
    await drain(50_000)
    expect(cards).toEqual([[a]])
  })

  it('reselects at expiry and does not send a consumed batch or hold a working chat', async () => {
    const a = post('first')
    await drain(10_000)
    db.markAsRead([a], { kind: 'orca' })
    await drain(50_000)
    expect(cards).toEqual([])
    idle = false
    const b = post('second')
    await drain()
    expect(cards).toEqual([[b]])
  })

  it('an urgent question releases the pending batch immediately in order', async () => {
    const a = post('first')
    await drain(10_000)
    const b = post('question', 'question')
    await drain()
    expect(cards).toEqual([[a, b]])
  })
})
