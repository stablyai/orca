// A check that claimed mail but has not acked it must not make a waiting wake card look consumed.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import type { StructuredSendAnswer } from '../../../../native-chat/agent-session-journal/submissions/journal-mail-observation'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { orchestrationMailNotice } from '#shared/agent-session/journal/agent-session-message-source'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import type { StructuredMailboxPointerHost } from './structured-mailbox-pointer-host-contract'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'

const SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000848')

type Card = {
  operationId: string
  body: AgentJournalMessageItem
  state: 'accepted' | 'waiting' | 'withdrawn'
}

class Chat {
  cards = new Map<string, Card>()
  wakes = 0

  host(): StructuredMailboxPointerHost {
    const observe = (operationId: string): StructuredSendAnswer => {
      const state = this.cards.get(operationId)?.state
      return state ? { kind: state } : { kind: 'absent' }
    }
    return {
      send: async (input) => {
        if (!input.stillOwed()) {
          return { kind: 'obsolete' }
        }
        if (!this.cards.has(input.operationId)) {
          this.cards.set(input.operationId, {
            operationId: input.operationId,
            body: input.body,
            state: 'waiting'
          })
        }
        input.admitted?.()
        return { kind: 'queued' }
      },
      observe: async (_sessionId, operationId) => observe(operationId),
      observeMail: async (attempt) => ({
        epoch: 'epoch-1',
        state: observe(attempt.operation_id),
        body: this.cards.get(attempt.operation_id)?.body ?? null,
        withdrawal:
          this.cards.get(attempt.operation_id)?.state === 'withdrawn' ? 'system' : 'unknown'
      }),
      wakeQueue: () => {
        this.wakes += 1
      },
      withdraw: async (_sessionId, operationId) => {
        const card = this.cards.get(operationId)
        if (card?.state === 'waiting') {
          card.state = 'withdrawn'
        }
        return observe(operationId)
      },
      waitingCard: async (_sessionId, operationId) =>
        this.cards.get(operationId)?.state === 'waiting',
      idle: async () => false,
      currentFence: () => 1,
      watchJournal: () => () => undefined
    }
  }

  waiting(): Card[] {
    return [...this.cards.values()].filter((card) => card.state === 'waiting')
  }
}

async function drain(): Promise<void> {
  for (let turn = 0; turn < 10; turn++) {
    await new Promise<void>((resolve) => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(0)
  }
}

let db: OrchestrationDb
let chat: Chat

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  db = new OrchestrationDb(':memory:')
  chat = new Chat()
})
afterEach(() => {
  db.close()
  vi.useRealTimers()
})

it('holds a waiting wake card while a check claim is still unacked and unread', async () => {
  const run = db.runs.createRun({
    objective: 'held claim',
    coordinatorHandle: 'coord',
    coordinatorPaneKey: 'tab:11111111-1111-4111-8111-111111111111'
  })
  const mailbox = `run:${run.id}`
  const message = db.messages.insertMessage({
    runId: run.id,
    from: 'orca_session_id:peer',
    to: mailbox,
    subject: 'paired reply',
    body: 'paired reply',
    type: 'status'
  })
  const delivery = new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => db,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: (handle) =>
      handle === mailbox ? { sessionId: SESSION, dispatchId: null } : null,
    mailboxEnded: () => false,
    unresolvedCustody: () => 'elsewhere',
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'peer', agent: null }),
    host: chat.host()
  })

  delivery.deliverForHandle(mailbox)
  await drain()
  expect(chat.waiting()).toHaveLength(1)
  const [waiting] = chat.waiting()
  expect(
    orchestrationMailNotice(waiting!.body.from!)?.messages.map(({ messageId }) => messageId)
  ).toEqual([message.id])

  const claim = db.runDeliveries.getOrCreateRunDelivery({
    runId: run.id,
    consumerGeneration: run.consumer_generation
  })
  expect(claim?.messages.map((row) => row.id)).toEqual([message.id])
  expect(db.inbox.getMessageById(message.id)?.read).toBe(0)
  expect(delivery.owedNow(SESSION, waiting!.body.from!, db)).toBe('unavailable')

  delivery.withdrawStale([mailbox])
  await drain()
  expect(waiting!.state).toBe('waiting')
  expect(db.inbox.getMessageById(message.id)?.read).toBe(0)
  expect(db.structuredMailSends.hasStructuredMailSend(mailbox)).toBe(true)
  expect(chat.wakes).toBe(0)

  db.runDeliveries.acknowledgeRunDelivery({
    runId: run.id,
    consumerGeneration: run.consumer_generation,
    deliveryId: claim!.delivery.id,
    taker: { kind: 'shell' }
  })
  expect(delivery.owedNow(SESSION, waiting!.body.from!, db)).toBe('stale')
  delivery.withdrawStale([mailbox])
  await drain()
  expect(waiting!.state).toBe('withdrawn')
  expect(db.inbox.getMessageById(message.id)?.read).toBe(1)
})

async function queuePair(narrowBatch?: StructuredMailboxPointerHost['narrowBatch']) {
  const run = db.runs.createRun({
    objective: 'paired mail',
    coordinatorHandle: 'coord',
    coordinatorPaneKey: 'tab:11111111-1111-4111-8111-111111111111'
  })
  const mailbox = `run:${run.id}`
  const first = db.messages.insertMessage({
    runId: run.id,
    from: 'orca_session_id:peer',
    to: mailbox,
    subject: 'first',
    body: 'first',
    type: 'status'
  })
  const second = db.messages.insertMessage({
    runId: run.id,
    from: 'orca_session_id:other',
    to: mailbox,
    subject: 'second',
    body: 'second',
    type: 'status'
  })
  const delivery = new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => db,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: (handle) =>
      handle === mailbox ? { sessionId: SESSION, dispatchId: null } : null,
    mailboxEnded: () => false,
    unresolvedCustody: () => 'elsewhere',
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'peer', agent: null }),
    host: { ...chat.host(), narrowBatch }
  })

  delivery.deliverForHandle(mailbox)
  await drain()
  expect(chat.waiting()).toHaveLength(1)
  const [waiting] = chat.waiting()
  expect(
    orchestrationMailNotice(waiting!.body.from!)?.messages.map(({ messageId }) => messageId)
  ).toEqual([first.id, second.id])
  return { run, mailbox, first, second, delivery, waiting: waiting! }
}

it('withdraws a mixed waiting card and offers only the active peer’s mail again', async () => {
  const stopped = new Set<string>()
  const { mailbox, first, second, delivery, waiting } = await queuePair((_session, rows) => ({
    messages: rows.filter((row) => !stopped.has(row.from_handle)),
    ended: rows.filter((row) => stopped.has(row.from_handle)).map((row) => row.id)
  }))

  stopped.add(first.from_handle)
  await delivery.deliverRestoredForHandle(mailbox)

  expect(waiting.state).toBe('withdrawn')
  expect(chat.wakes).toBe(0)
  expect(
    chat
      .waiting()
      .map((card) =>
        orchestrationMailNotice(card.body.from!)?.messages.map(({ messageId }) => messageId)
      )
  ).toEqual([[second.id]])
  expect(db.structuredMailSends.getStructuredMailSend(mailbox, first.id)).toBeUndefined()
  expect(db.inbox.getMessageById(second.id)?.read).toBe(0)
})

it('still withdraws a waiting card when a check claims only part of it', async () => {
  const { run, mailbox, first, second, delivery, waiting } = await queuePair()
  const claim = db.runDeliveries.getOrCreateRunDelivery({
    runId: run.id,
    consumerGeneration: run.consumer_generation,
    limit: 1
  })
  expect(claim?.messages.map((row) => row.id)).toEqual([first.id])
  expect(delivery.owedNow(SESSION, waiting.body.from!, db)).toBe('stale')

  delivery.withdrawStale([mailbox])
  await drain()
  expect(waiting.state).toBe('withdrawn')
  expect(db.inbox.getMessageById(first.id)?.read).toBe(0)
  expect(db.inbox.getMessageById(second.id)?.read).toBe(0)
  expect(chat.waiting()).toHaveLength(1)
  expect(
    orchestrationMailNotice(chat.waiting()[0]!.body.from!)?.messages.map(
      ({ messageId }) => messageId
    )
  ).toEqual([second.id])
})
