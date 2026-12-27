// A check that ends before taking its claim has withdrawn the chat's card: its mail must wake the chat again.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import {
  orchestrationMailNotice,
  readAgentMessageSource
} from '#shared/agent-session/journal/agent-session-message-source'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { HOST_TEST_NOW } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { openBatchTurn } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queue-batch.test-fixture'
import { createQueuedMessageTestRig } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { eraseRpcMethods } from '../../../rpc/core'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'
import { OrchestrationDb } from '../../db/orchestration-db'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'

const SESSION = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a36')
const ADDRESS = formatOrcaSessionAddress(SESSION)

type Card = { body: AgentJournalMessageItem; state: 'waiting' | 'withdrawn' }

let db: OrchestrationDb
let runtime: OrcaRuntimeService
let cards: Map<string, Card>
let journalWatchers: Set<() => void>
/** Holds a check's withdrawal open, as a busy session lane does. */
let lane: PromiseWithResolvers<void>
let withdrawalsStarted: number
let mailbox: string

async function drain(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

async function withdraw(operationId: string): Promise<void> {
  const card = cards.get(operationId)
  if (card?.state === 'waiting') {
    card.state = 'withdrawn'
    journalWatchers.forEach((changed) => changed())
  }
}

function waitingMail(): string[][] {
  return [...cards.values()]
    .filter((card) => card.state === 'waiting')
    .map((card) =>
      (orchestrationMailNotice(readAgentMessageSource(card.body.from))?.messages ?? []).map(
        ({ messageId }) => messageId
      )
    )
}

function mail(): string {
  return db.messages.insertMessage({
    runId: mailbox.slice('run:'.length),
    from: 'term_worker',
    to: mailbox,
    subject: 'Worker finished',
    body: 'done'
  }).id
}

async function check(signal?: AbortSignal, wait = false): Promise<unknown> {
  const method = eraseRpcMethods(ORCHESTRATION_METHODS).find(
    ({ name }) => name === 'orchestration.check'
  )
  if (!method?.params || 'stream' in method) {
    throw new Error('orchestration.check method not found')
  }
  const run = mailbox.slice('run:'.length)
  return method.handler(method.params.parse({ terminal: ADDRESS, run, wait }), {
    runtime,
    signal,
    orchestrationCaller: {
      address: ADDRESS,
      terminalHandle: null,
      paneKey: null,
      orcaSessionId: SESSION,
      sessionId: SESSION,
      workspaceId: 'ws_test'
    }
  })
}

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  runtime = new OrcaRuntimeService(null)
  runtime.parts.crew.setOrchestrationDb(db)
  cards = new Map()
  journalWatchers = new Set()
  lane = Promise.withResolvers<void>()
  withdrawalsStarted = 0
  mailbox = `run:${
    db.runs.createRun({
      objective: 'untaken claim',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: SESSION
    }).id
  }`
})

function useBusyChat(): void {
  const stateOf = (operationId: string) => ({
    kind: cards.get(operationId)?.state ?? ('absent' as const)
  })
  const observeMail = async (attempt: { operation_id: string }) => ({
    epoch: 'e1',
    state: stateOf(attempt.operation_id),
    body: cards.get(attempt.operation_id)?.body ?? null,
    withdrawal:
      cards.get(attempt.operation_id)?.state === 'withdrawn'
        ? ('system' as const)
        : ('unknown' as const)
  })
  const chat = new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => db,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: (handle) =>
      handle === mailbox ? { sessionId: SESSION, dispatchId: null } : null,
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'Worker', agent: null }),
    host: {
      send: async ({ operationId, body, admitted }) => {
        cards.set(operationId, { body, state: 'waiting' })
        admitted?.()
        return { kind: 'queued' }
      },
      observe: async (_session, operationId) => stateOf(operationId),
      observeMail,
      wakeQueue: () => {},
      withdraw: async (_session, operationId) => {
        await withdraw(operationId)
        return stateOf(operationId)
      },
      currentFence: () => 1,
      watchJournal: (_session, onActivity) => {
        journalWatchers.add(onActivity)
        return () => journalWatchers.delete(onActivity)
      }
    }
  })
  vi.spyOn(runtime, 'withdrawStaleChatMail').mockImplementation((touched) =>
    chat.withdrawStale(touched)
  )
  vi.spyOn(runtime, 'deliverPendingMessagesForHandle').mockImplementation((handle) => {
    chat.deliverForHandle(handle)
  })
  const host = {
    deps: {
      store: {
        getConversation: () => ({ currentFence: 1 }),
        getRecord: () => undefined,
        listConversations: () => [],
        listRecords: () => []
      }
    },
    conversation: async () => ({
      journal: { queuedMessages: { get: async () => undefined } }
    }),
    queued: {
      queuedMessageDelete: async (_caller: unknown, { messageId }: { messageId: string }) => {
        withdrawalsStarted += 1
        await lane.promise
        await withdraw(messageId)
        return { ok: true, value: { deleted: true } }
      }
    },
    reads: { mailObservation: observeMail }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a check only withdraws and observes cards here.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
}

afterEach(() => {
  lane.resolve()
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
  db.close()
})

it('offers mail to the chat again when the check that claimed it is aborted', async () => {
  useBusyChat()
  const first = mail()
  runtime.withdrawStaleChatMail([mailbox])
  await drain()
  expect(waitingMail()).toEqual([[first]])

  const caller = new AbortController()
  const checked = check(caller.signal).catch((error: unknown) => error)
  await drain()
  expect(withdrawalsStarted).toBe(1)
  const later = mail()
  caller.abort()
  expect(await checked).toEqual(new Error('request_aborted'))
  lane.resolve()
  await drain()

  expect(waitingMail().flat().sort()).toEqual([first, later].sort())
  expect(db.mailboxDeliveries.getOutstandingMailboxDelivery(mailbox)).toBeUndefined()
  expect(db.inbox.getMessageById(first)?.read).toBe(0)
})

it('leaves a claim to the other check it woke when only one is aborted', async () => {
  useBusyChat()
  const caller = new AbortController()
  const aborted = check(caller.signal, true).catch((error: unknown) => error)
  const other = check(undefined, true)
  await drain()
  const id = mail()
  runtime.withdrawStaleChatMail([mailbox])
  await drain()
  expect(waitingMail()).toEqual([[id]])
  runtime.notifyMessageArrived(mailbox, 'status')
  await drain()
  expect(withdrawalsStarted).toBe(2)

  caller.abort()
  expect(await aborted).toEqual(new Error('request_aborted'))
  lane.resolve()
  expect(await other).toMatchObject({ messages: [{ id }] })
  await drain()

  expect(db.inbox.getMessageById(id)?.read).toBe(1)
  expect(waitingMail()).toEqual([])
})

it('hands a waiting card over once when an aborted check fences its unread claim', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(HOST_TEST_NOW)
  const rig = await createQueuedMessageTestRig({
    sessionId: SESSION,
    hostDeps: { queuedAgentMessageOwed: (id, from) => runtime.structuredSessionMail.owed(id, from) }
  })
  setStructuredAgentSessionHost(rig.host)
  const delivery = runtime.parts.mail.orchestrationStructuredMailboxPointerDelivery
  const caller = new AbortController()
  try {
    await rig.store.setSessionTabVisibility(SESSION, true)
    rig.adapter.steeringMode = () => 'queue'
    const finish = await openBatchTurn(rig)
    const id = mail()
    await delivery.deliverRestoredForHandle(mailbox)
    const [send] = db.structuredMailSends.getStructuredMailSends(mailbox)
    expect(send).toMatchObject({ message_id: id, session_id: SESSION })
    const card = send!.operation_id
    expect(await rig.drafts()).toMatchObject([{ messageId: card, state: 'waiting' }])

    // Only the check's delete is in flight. Independent settlement can still withdraw the card.
    const started = Promise.withResolvers<void>()
    const remove = rig.host.queued.queuedMessageDelete.bind(rig.host.queued)
    vi.spyOn(rig.host.queued, 'queuedMessageDelete').mockImplementationOnce(async (...args) => {
      started.resolve()
      await lane.promise
      return remove(...args)
    })
    const checked = check(caller.signal).catch((error: unknown) => error)
    await Promise.race([started.promise, checked])
    const claim = db.mailboxDeliveries.getOutstandingMailboxDelivery(mailbox)!
    expect(claim.messageIds).toEqual([id])
    await delivery.deliverRestoredForHandle(mailbox)
    await finish('success')
    await rig.host.queued.refresh.andDeliver(SESSION)
    expect(await rig.drafts()).toMatchObject([{ messageId: card, state: 'waiting' }])
    expect(await rig.handoff(card)).toBeUndefined()
    expect(db.structuredMailSends.getStructuredMailSend(mailbox, id)).toEqual(send)

    caller.abort()
    expect(await checked).toEqual(new Error('request_aborted'))
    expect(db.mailboxDeliveries.getDeliveryRaw(claim.id)?.status).toBe('fenced')
    await eventually(async () => expect((await rig.handoff(card))?.handedOverAt).toBeTruthy())
    lane.resolve()
    await rig.settleAccepted(await rig.handoffId(card), 'mail')
    delivery.onJournalActivity(SESSION)
    delivery.onJournalActivity(SESSION)
    await delivery.afterPass(mailbox, async () => {})
    expect(db.inbox.getMessageById(id)?.read).toBe(1)
    expect(db.structuredMailSends.hasStructuredMailSend(mailbox)).toBe(false)
    const linked = await rig.journal().reads.input({ kind: 'linked-to', messageId: card })
    expect(linked.submissions).toHaveLength(1)
  } finally {
    caller.abort()
    lane.resolve()
    runtime.stopRestoredMailRedrive()
    runtime.parts.mail.mailPointerRepointScheduler.clear()
    await rig.dispose()
  }
})
