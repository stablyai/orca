import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'
import '../contract-constants'
import './mailbox-routing-page'
import '../dispatch-row-writer'
import '../attempt-outcome-projection'
import { compareMessagesByPriorityThenSequence } from './message-priority-order'
import { selectUnfilteredMailboxMessageIds } from './role-mailbox-filtered-selection'
import { admitStructuredMailCard } from '../../mailbox/structured-pointer/structured-mail-card-admission'
import { StructuredMailAuthority } from '../../mailbox/structured-mail/structured-mail-custody'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'

const TARGET_HANDLE = 'dispatch:ctx_priority_test'
const TEST_SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000011')

function seedMixedPriorityMessages(db: OrchestrationDb, runId?: string) {
  const n1 = db.insertMessage({
    from: 'sender_a',
    to: TARGET_HANDLE,
    subject: 'normal 1',
    body: 'first normal',
    priority: 'normal',
    runId
  })
  const n2 = db.insertMessage({
    from: 'sender_a',
    to: TARGET_HANDLE,
    subject: 'normal 2',
    body: 'second normal',
    priority: 'normal',
    runId
  })
  const h1 = db.insertMessage({
    from: 'sender_b',
    to: TARGET_HANDLE,
    subject: 'high 1',
    body: 'first high',
    priority: 'high',
    runId
  })
  const u1 = db.insertMessage({
    from: 'sender_c',
    to: TARGET_HANDLE,
    subject: 'urgent 1',
    body: 'first urgent',
    priority: 'urgent',
    runId
  })
  const h2 = db.insertMessage({
    from: 'sender_b',
    to: TARGET_HANDLE,
    subject: 'high 2',
    body: 'second high',
    priority: 'high',
    runId
  })
  const u2 = db.insertMessage({
    from: 'sender_c',
    to: TARGET_HANDLE,
    subject: 'urgent 2',
    body: 'second urgent',
    priority: 'urgent',
    runId
  })
  return { n1, n2, h1, u1, h2, u2 }
}

describe('priority-ordered mailbox selection and drain', () => {
  let db: OrchestrationDb | undefined

  afterEach(() => {
    db?.close()
    db = undefined
    vi.restoreAllMocks()
  })

  it('orders getUnreadMessages as urgent -> high -> normal with FIFO sequence within each tier', () => {
    db = new OrchestrationDb(':memory:')
    const seeded = seedMixedPriorityMessages(db)

    const unread = db.getUnreadMessages(TARGET_HANDLE)
    expect(unread.map((m) => m.id)).toEqual([
      seeded.u1.id,
      seeded.u2.id,
      seeded.h1.id,
      seeded.h2.id,
      seeded.n1.id,
      seeded.n2.id
    ])
  })

  it('orders getUndeliveredUnreadMessages by priority while keeping getUndeliveredUnreadSequence at max sequence', () => {
    db = new OrchestrationDb(':memory:')
    const seeded = seedMixedPriorityMessages(db)

    const topTwo = db.getUndeliveredUnreadMessages(TARGET_HANDLE, undefined, { limit: 2 })
    expect(topTwo.map((m) => m.id)).toEqual([seeded.u1.id, seeded.u2.id])

    const allUndelivered = db.getUndeliveredUnreadMessages(TARGET_HANDLE)
    expect(allUndelivered.map((m) => m.id)).toEqual([
      seeded.u1.id,
      seeded.u2.id,
      seeded.h1.id,
      seeded.h2.id,
      seeded.n1.id,
      seeded.n2.id
    ])

    // High-water sequence probe must stay at the latest sequence regardless of priority.
    expect(db.getUndeliveredUnreadSequence(TARGET_HANDLE, {})).toBe(seeded.u2.sequence)

    // Even when the newest row is normal, max sequence remains the newest normal row.
    const n3 = db.insertMessage({
      from: 'sender_a',
      to: TARGET_HANDLE,
      subject: 'normal 3',
      body: 'latest sequence normal',
      priority: 'normal'
    })
    expect(db.getUndeliveredUnreadSequence(TARGET_HANDLE, {})).toBe(n3.sequence)
  })

  it('orders staged pointer messages in getPendingMailboxPointerMessages by priority then sequence', () => {
    db = new OrchestrationDb(':memory:')
    const seeded = seedMixedPriorityMessages(db)

    const staged = db.stageMailboxPointerEnter(
      [seeded.n1.id, seeded.n2.id, seeded.h1.id, seeded.u1.id, seeded.h2.id, seeded.u2.id],
      { ptyId: 'pty_1', processIncarnation: 'inc_1' }
    )
    expect(staged).toBe(true)

    const pending = db.getPendingMailboxPointerMessages(TARGET_HANDLE)
    expect(pending.map((m) => m.id)).toEqual([
      seeded.u1.id,
      seeded.u2.id,
      seeded.h1.id,
      seeded.h2.id,
      seeded.n1.id,
      seeded.n2.id
    ])
  })

  it('orders selectUnfilteredMailboxMessageIds by priority then sequence and respects limit', () => {
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'Priority selection test',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    })
    const seeded = seedMixedPriorityMessages(db, run.id)

    const topThree = selectUnfilteredMailboxMessageIds(
      db,
      { runId: run.id, mailboxHandle: TARGET_HANDLE },
      3
    )
    expect(topThree).toEqual([seeded.u1.id, seeded.u2.id, seeded.h1.id])

    const sqlite = (db as unknown as { db: Database.Database }).db
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM messages').get()).toEqual({ count: 6 })
  })

  it('orders folded structured-mail card members via compareMessagesByPriorityThenSequence', async () => {
    db = new OrchestrationDb(':memory:')
    const seeded = seedMixedPriorityMessages(db)
    const rows = [seeded.n1, seeded.h1, seeded.u1, seeded.n2, seeded.u2, seeded.h2]

    expect(rows.toSorted(compareMessagesByPriorityThenSequence).map((m) => m.id)).toEqual([
      seeded.u1.id,
      seeded.u2.id,
      seeded.h1.id,
      seeded.h2.id,
      seeded.n1.id,
      seeded.n2.id
    ])

    const sentTexts: string[] = []
    const step = await admitStructuredMailCard(
      {
        deps: {
          getDb: () => db ?? null,
          getMessageWaiters: () => undefined,
          resolveStructuredTarget: () => null,
          senderSnapshot: () => ({ name: 'Sender', agent: 'codex' }),
          host: {
            send: async (input) => {
              sentTexts.push(JSON.stringify(input.body))
              return { kind: 'queued' }
            },
            observe: async () => ({ kind: 'waiting' }),
            wakeQueue: () => {},
            withdraw: async () => ({ kind: 'withdrawn' }),
            currentFence: () => 1,
            watchJournal: () => () => {}
          },
          getCliCommand: () => 'orca'
        },
        authority: new StructuredMailAuthority({
          getDb: () => db ?? null,
          resolve: () => ({ sessionId: TEST_SESSION, dispatchId: null })
        }),
        replyFollowUp: () => undefined,
        redeliver: () => {}
      },
      db,
      TARGET_HANDLE,
      { sessionId: TEST_SESSION, dispatchId: null },
      [seeded.n1, seeded.h1, seeded.u1],
      () => ({ name: 'Sender', agent: 'codex' })
    )

    expect(step).toBe('next')
    expect(sentTexts).toHaveLength(1)
    const payload = sentTexts[0]!
    const urgentPos = payload.indexOf('urgent 1')
    const highPos = payload.indexOf('high 1')
    const normalPos = payload.indexOf('normal 1')
    expect(urgentPos).toBeGreaterThan(-1)
    expect(highPos).toBeGreaterThan(urgentPos)
    expect(normalPos).toBeGreaterThan(highPos)
  })
})
