import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { structuredAgentSessionMessageSendMutation } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  AGENT_CONVERSATION_CHANGED_MESSAGE,
  AGENT_CONVERSATION_REFUSAL_CODES,
  type AgentReadResult,
  type AgentSendReceipt,
  type AgentSendResult,
  type AgentWaitResult
} from '#shared/agent-conversations/agent-conversation-contracts'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { readTestHostJournal } from '../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import { withTestAgentSessionDatabase } from '../agent-session/records/agent-session-record-store-persistence.test-fixture'
import { createOrchestrationRpcHarness } from '../rpc/methods/orchestration/rpc-test-harness'
import { RpcDispatcher } from '../rpc/dispatcher'
import type { RpcResponse } from '../rpc/core'
import type { RpcDispatchStreamingOptions } from '../rpc/dispatch/dispatcher-stream-options'
import { AGENT_CONVERSATION_METHODS } from '../rpc/methods/agent-conversations/agent-conversation-methods'
import { MUTATION_RECEIPT_MAX_ROWS } from '../orchestration/db/mutation-receipts/mutation-receipt-capacity'
import {
  CHAT,
  clearChat,
  liveTurn,
  rewindRefusalMessage,
  writeTurn
} from './agent-conversation-send-wait-turns.test-fixture'

const ADDRESS = `orca_session_id:${CHAT}`
const h = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined
let directory: string | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  h.cleanup()
  if (directory) {
    rmSync(directory, { recursive: true, force: true })
    directory = undefined
  }
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function start(
  agent: 'codex' | 'claude' = 'codex',
  reportsEffort?: string,
  restartable?: true
) {
  directory = mkdtempSync(join(tmpdir(), 'orca-agent-send-'))
  const current = await createQueuedMessageTestRig({
    sessionId: CHAT,
    ...(agent === 'claude' ? { agent } : {}),
    ...(reportsEffort ? { reportsEffort } : {}),
    ...(restartable ? { restartable, rewind: async () => ({ ok: true as const }) } : {})
  })
  rig = current
  setStructuredAgentSessionHost(current.host)
  const state = h.setup(false, null, join(directory, 'orchestration.sqlite'))
  vi.spyOn(state.runtime.parts.bots.records, 'list').mockReturnValue([])
  vi.spyOn(state.runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
    undefined
  )
  let dispatcher = new RpcDispatcher({
    runtime: state.runtime,
    methods: AGENT_CONVERSATION_METHODS
  })
  let rpc = 0
  const dispatch = (
    method: string,
    params: unknown,
    extra: Record<string, unknown> = {},
    options?: RpcDispatchStreamingOptions
  ) =>
    dispatcher.dispatch(
      { id: `rpc-${++rpc}`, authToken: 'test-token', method, params, ...extra },
      options
    )
  const send = (
    requestId: string,
    text: string,
    options: { now?: true; replayOnly?: true; ifConversation?: string } = {}
  ) =>
    dispatch(
      'agent.send',
      {
        id: ADDRESS,
        text,
        ...(options.now ? { now: true } : {}),
        ...(options.ifConversation !== undefined ? { ifConversation: options.ifConversation } : {})
      },
      {
        orchestrationRequestId: requestId,
        ...(options.replayOnly
          ? { orchestrationContractVersion: ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION }
          : {})
      }
    )
  const agentWait = async (requestId: string, timeoutMs = 500): Promise<AgentWaitResult> =>
    resultOf<AgentWaitResult>(await dispatch('agent.wait', { requestId, timeoutMs }))
  /** Orca quits and starts again over the same orchestration database and chat records.
   *  `whileClosed` edits the saved chat between the two, when no host holds its position. */
  const restart = async (whileClosed?: () => Promise<void>): Promise<void> => {
    await current.host.flushAllStreamedEvents()
    await whileClosed?.()
    current.crashRestartHostProcess()
    setStructuredAgentSessionHost(current.host)
    h.reopenDatabase()
    dispatcher = new RpcDispatcher({ runtime: state.runtime, methods: AGENT_CONVERSATION_METHODS })
  }
  return { ...state, rig: current, dispatch, send, agentWait, restart }
}

function resultOf<T>(response: RpcResponse): T {
  if (!response.ok) {
    throw new Error(`${response.error.code}: ${response.error.message}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each call names the method whose result type it reads
  return response.result as T
}

function receiptOf(response: RpcResponse): AgentSendReceipt {
  const result = resultOf<AgentSendResult>(response)
  if (result.status !== 'accepted') {
    throw new Error(`send refused: ${result.message}`)
  }
  return result.receipt
}

/** The journal records a handoff before the provider actually receives it. */
async function handoffOf(current: QueuedMessageTestRig, draftId: string): Promise<string> {
  let id = ''
  await eventually(async () => {
    const handoff = await current.handoff(draftId)
    if (
      handoff?.handedOverAt === undefined ||
      !current.dispatch.mock.calls.some(
        ([send]) => send.clientMessageId === handoff.clientMessageId
      )
    ) {
      throw new Error(`Waiting for the provider to receive draft ${draftId}`)
    }
    id = handoff.clientMessageId
  })
  return id
}

/** Every input the chat holds for one operation: its submissions, handoffs and card. */
async function inputsFor(current: QueuedMessageTestRig, operationId: string): Promise<number> {
  const journal = await readTestHostJournal(current.host, CHAT)
  const cards = await current.drafts()
  return (
    journal.submissions.filter(
      (entry) => entry.clientMessageId === operationId || entry.queuedMessageId === operationId
    ).length + cards.filter((card) => card.messageId === operationId).length
  )
}

const REQUEST_A = '0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e'
const REQUEST_B = '1e7a4a1f-7c1e-4c9f-8e5d-4a3b2c1d0e9f'
const REQUEST_C = '2f8b5b20-8d2f-4da0-9f6e-5b4c3d2e1fa0'

it('mints the chat its own operation ID and saves it before the chat is called', async () => {
  const { send, db, rig: current } = await start()
  const fingerprint = db.mutationReceipts.getOrCreateLocalMutationCallerFingerprint()
  const realSend = current.host.send
  const seen: { operationId: string; pending: unknown }[] = []
  vi.spyOn(current.host, 'send').mockImplementation(async (caller, params) => {
    const row = db.mutationReceipts.getMutationReceipt(fingerprint, REQUEST_A)
    seen.push({
      operationId: params.envelope.clientOperationId,
      pending: row?.state === 'pending' ? JSON.parse(row.receipt ?? 'null') : null
    })
    return realSend(caller, params)
  })

  const receipt = receiptOf(await send(REQUEST_A, 'hello'))

  expect(seen).toHaveLength(1)
  const [{ operationId, pending }] = seen
  // The chat's own `<13-digit ms>-<32 hex>` shape, never the transport's UUID.
  expect(operationId).toMatch(/^\d{13}-[0-9a-f]{32}$/)
  expect(pending).toMatchObject({ chat: { sessionId: CHAT, operationId } })
  expect(receipt).toMatchObject({
    requestId: REQUEST_A,
    orcaSessionId: CHAT,
    delivery: 'admitted_submitted',
    chat: { sessionId: CHAT, operationId }
  })
  // The request UUID itself would have been refused by the chat.
  const refused = await realSend(
    QUEUED_RIG_CALLER,
    structuredAgentSessionMessageSendMutation({
      sessionId: CHAT,
      clientOperationId: REQUEST_B,
      expectedRuntimeFence: receipt.chat.fence,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] }
    })
  )
  expect(refused).toMatchObject({ ok: false, refusal: { code: 'agent_session_operation_invalid' } })
})

it('two same-text sends behind a live turn each end with their own turn', async () => {
  const { send, agentWait, rig: current } = await start()
  const person = await liveTurn(current, 'person-turn')
  const first = receiptOf(await send(REQUEST_A, 'same text'))
  const second = receiptOf(await send(REQUEST_B, 'same text'))
  expect([first.delivery, second.delivery]).toEqual(['admitted_queued', 'admitted_queued'])
  expect(first.chat.fingerprint).toBe(second.chat.fingerprint)

  expect(await agentWait(REQUEST_A)).toMatchObject({ status: 'timed_out', stage: 'queued' })
  // The turn running when they were sent ends: neither message's turn has.
  await writeTurn(current, person, 'person-turn', 'completed', 'success')
  const firstHandoff = await handoffOf(current, first.chat.operationId)
  expect((await agentWait(REQUEST_A)).status).toBe('timed_out')
  expect((await agentWait(REQUEST_B)).status).toBe('timed_out')

  await current.settleAccepted(firstHandoff, 'first-turn')
  await writeTurn(current, firstHandoff, 'first-turn', 'running')
  expect(await agentWait(REQUEST_A)).toMatchObject({ status: 'timed_out', stage: 'turn_running' })
  await writeTurn(current, firstHandoff, 'first-turn', 'completed', 'success')
  // Until the next card's handoff is echoed, its place can't rule it out of this turn.
  expect(await agentWait(REQUEST_A)).toMatchObject({ status: 'done', outcome: 'success' })
  // The same text in the turn that just ended is not the second message's turn.
  expect((await agentWait(REQUEST_B)).status).toBe('timed_out')

  const secondHandoff = await handoffOf(current, second.chat.operationId)
  await current.settleAccepted(secondHandoff, 'second-turn')
  await writeTurn(current, secondHandoff, 'second-turn', 'completed', 'failure')
  expect(await agentWait(REQUEST_B)).toMatchObject({
    status: 'done',
    turn: 'own',
    outcome: 'failure'
  })
  expect(await agentWait(REQUEST_A)).toMatchObject({ status: 'done', outcome: 'success' })
})

it('a plain send stays behind messages held by a failed turn', async () => {
  const { send, rig: current } = await start()
  const person = await liveTurn(current, 'person-turn')
  const held = receiptOf(await send(REQUEST_A, '/compact'))
  await writeTurn(current, person, 'person-turn', 'completed', 'failure')

  const later = receiptOf(await send(REQUEST_B, 'continue'))
  expect((await current.drafts()).map((card) => card.messageId)).toEqual([
    held.chat.operationId,
    later.chat.operationId
  ])
})

it('an edited card never completes as the message that was sent', async () => {
  const { send, agentWait, rig: current } = await start()
  await liveTurn(current, 'person-turn')
  const sent = receiptOf(await send(REQUEST_A, 'original'))
  const fields = {
    messageId: sent.chat.operationId,
    text: 'edited',
    expectedBodyFingerprint: sent.chat.fingerprint
  }
  expect(
    await current.host.queued.queuedMessageUpdate(QUEUED_RIG_CALLER, {
      ...fields,
      envelope: current.envelope(fields, 'agentSession.queuedMessageUpdate', hostTestOperationId())
    })
  ).toMatchObject({ ok: true })

  expect(await agentWait(REQUEST_A)).toMatchObject({ status: 'unproven', reason: 'edited' })
})

it('a steer with only a planned turn proves nothing; the exact shared turn does', async () => {
  const { send, agentWait, rig: current } = await start()
  const person = await liveTurn(current, 'person-turn')
  const planned = receiptOf(await send(REQUEST_A, 'steer one', { now: true }))
  const plannedHandoff = await handoffOf(current, planned.chat.operationId)
  expect(await agentWait(REQUEST_A)).toMatchObject({ status: 'timed_out', stage: 'submitted' })
  // Accepted with no record of the turn it joined: its planned scope alone is no proof.
  await current.settleAccepted(plannedHandoff, 'steer-one-echo')
  expect(await agentWait(REQUEST_A)).toMatchObject({
    status: 'unproven',
    reason: 'shared_unattributed'
  })

  const joined = receiptOf(await send(REQUEST_B, 'steer two', { now: true }))
  const joinedHandoff = await handoffOf(current, joined.chat.operationId)
  const turn = {
    provider: 'codex' as const,
    threadId: HOST_TEST_THREAD,
    turnId: 'person-turn',
    ordinal: 0
  }
  await current.host.mutations.settleLateDispatch({
    sessionId: CHAT,
    clientMessageId: joinedHandoff,
    providerIdentity: { ...turn, turnId: 'turn-steer-two-echo' },
    answeredInTurn: { turn, via: 'steer' }
  })
  expect(await agentWait(REQUEST_B)).toMatchObject({ status: 'timed_out', stage: 'turn_running' })

  await writeTurn(current, person, 'person-turn', 'completed', 'success')
  // The provider named the turn the second steer joined; nothing names the first one's, so the
  // end of the turn it was steered into is no proof for it.
  expect(await agentWait(REQUEST_B)).toMatchObject({
    status: 'done',
    turn: 'shared',
    outcome: 'success'
  })
  expect(await agentWait(REQUEST_A)).toMatchObject({
    status: 'unproven',
    reason: 'shared_unattributed'
  })
})

/** Picks settings for the chat's next turn while one runs. */
async function chooseForNextTurn(
  current: QueuedMessageTestRig,
  options: Readonly<Record<string, string>>
): Promise<void> {
  const record = current.store.getRecord(CHAT)!
  await current.store.replaceSessionOptions({
    sessionId: CHAT,
    fence: record.lease.runtimeFence,
    options: { ...record.options, ...options },
    now: HOST_TEST_NOW
  })
}

async function chooseApproval(current: QueuedMessageTestRig, permissionMode: string) {
  await current.store.replaceSessionOptions({
    sessionId: CHAT,
    fence: current.store.getRecord(CHAT)!.lease.runtimeFence,
    permissionMode,
    now: HOST_TEST_NOW
  })
}

it('--now joins the running Codex turn after the chat was set to another effort for its next one', async () => {
  const { send, rig: current } = await start('codex', 'xhigh')
  await liveTurn(current, 'turn-running')
  await chooseForNextTurn(current, { effort: 'high' })

  const now = receiptOf(await send(REQUEST_A, 'steer me in', { now: true }))
  const behind = receiptOf(await send(REQUEST_B, 'run me next'))

  // Handed over while the turn still runs, on that turn's effort; the other keeps the chat's.
  await handoffOf(current, now.chat.operationId)
  expect(await current.handoff(now.chat.operationId)).toMatchObject({
    options: { effort: 'xhigh' }
  })
  expect(await current.journal().queuedMessages.get(behind.chat.operationId)).toMatchObject({
    state: 'waiting',
    options: { effort: 'high' }
  })
  expect(current.store.getRecord(CHAT)?.options).toMatchObject({ effort: 'high' })
})

it('--now waits for its own turn when the chat was set to Plan during a normal Codex turn', async () => {
  const { send, rig: current } = await start('codex', 'xhigh')
  await liveTurn(current, 'turn-running')
  await chooseForNextTurn(current, { effort: 'high', interactionMode: 'plan' })

  const now = receiptOf(await send(REQUEST_A, 'plan this', { now: true }))

  expect(await current.journal().queuedMessages.get(now.chat.operationId)).toMatchObject({
    state: 'waiting',
    deliveryMode: 'queue',
    options: { effort: 'high', interactionMode: 'plan' }
  })
})

it('--now waits for its own turn when the chat was set to another approval mode during a Codex turn', async () => {
  const { send, rig: current } = await start('codex', 'xhigh')
  current.adapter.runningPermissionMode = () => 'ask'
  await liveTurn(current, 'turn-running')
  await chooseApproval(current, 'ask')
  await chooseForNextTurn(current, { effort: 'high' })
  const joined = receiptOf(await send(REQUEST_A, 'steer me in', { now: true }))
  const joinedHandoff = await handoffOf(current, joined.chat.operationId)
  // Held as a steer when the pick lands, so its claim decides; the next one's admission does.
  const held = receiptOf(await send(REQUEST_B, 'me too', { now: true }))
  await chooseApproval(current, 'full-access')
  const after = receiptOf(await send(REQUEST_C, 'and me', { now: true }))
  const ownTurn = { state: 'waiting', deliveryMode: 'queue', options: { effort: 'high' } }
  const card = (id: string) => current.journal().queuedMessages.get(id)
  expect(await card(after.chat.operationId)).toMatchObject(ownTurn)

  await current.settleAccepted(joinedHandoff, 'steer-echo')

  await eventually(async () => expect(await card(held.chat.operationId)).toMatchObject(ownTurn))
  expect(await card(after.chat.operationId)).toMatchObject(ownTurn)
})

it('--now that could not join before the Codex turn ended runs on the effort the chat was set to', async () => {
  const { send, rig: current } = await start('codex', 'xhigh')
  const person = await liveTurn(current, 'turn-running')
  await chooseForNextTurn(current, { effort: 'high' })
  const joined = receiptOf(await send(REQUEST_A, 'steer me in', { now: true }))
  const joinedHandoff = await handoffOf(current, joined.chat.operationId)
  // Held: the agent has not taken in the first one yet.
  const held = receiptOf(await send(REQUEST_B, 'me too', { now: true }))
  expect(await current.journal().queuedMessages.get(held.chat.operationId)).toMatchObject({
    state: 'waiting',
    deliveryMode: 'steer'
  })

  await writeTurn(current, person, 'turn-running', 'completed', 'success')
  await current.settleAccepted(joinedHandoff, 'steer-echo')

  await handoffOf(current, held.chat.operationId)
  expect(await current.handoff(held.chat.operationId)).toMatchObject({
    options: { effort: 'high' }
  })
})

it('a send the agent refused before any turn is refused, never done', async () => {
  const { send, agentWait, rig: current } = await start()
  const sent = receiptOf(await send(REQUEST_A, 'refuse me'))
  await eventually(async () =>
    expect((await current.submission(sent.chat.operationId))?.handedOverAt).toBeDefined()
  )
  await current.settleRejected(sent.chat.operationId, 'The model is not available.')
  expect(await agentWait(REQUEST_A)).toMatchObject({
    status: 'refused',
    reason: 'rejected_before_turn'
  })
})

it('after a restart the journal still proves the end, and a replaced context fences it', async () => {
  const { send, agentWait, restart, rig: current } = await start()
  const sent = receiptOf(await send(REQUEST_A, 'survive a restart'))
  await eventually(async () =>
    expect((await current.submission(sent.chat.operationId))?.handedOverAt).toBeDefined()
  )
  await current.settleAccepted(sent.chat.operationId, 'restart-turn')
  await writeTurn(current, sent.chat.operationId, 'restart-turn', 'completed', 'success')

  await restart()

  expect(await agentWait(REQUEST_A)).toMatchObject({
    status: 'done',
    turn: 'own',
    outcome: 'success'
  })
  // The same records under a context the message never entered.
  const { readAgentSendVerdict } = await import('./agent-conversation-wait')
  expect(
    await readAgentSendVerdict(current.host, { ...sent.chat, epoch: 'replaced-context' })
  ).toEqual({ status: 'fenced', reason: 'context_replaced' })
})

it('a lost reply after admission replays once after a restart, never sending twice', async () => {
  const { send, restart, db, rig: current } = await start()
  const realSend = current.host.send
  vi.spyOn(current.host, 'send').mockImplementationOnce(async (caller, params) => {
    await realSend(caller, params)
    throw new Error('connection to the chat lost')
  })
  const lost = await send(REQUEST_A, 'exactly once')
  expect(lost.ok).toBe(false)
  const row = db.mutationReceipts.getMutationReceipt(
    db.mutationReceipts.getOrCreateLocalMutationCallerFingerprint(),
    REQUEST_A
  )
  expect(row?.state).toBe('pending')
  const { chat }: AgentSendReceipt = JSON.parse(row?.receipt ?? 'null')
  expect(await inputsFor(current, chat.operationId)).toBe(1)

  await restart()
  const replayed = await send(REQUEST_A, 'exactly once', { replayOnly: true })

  expect(resultOf(replayed)).toMatchObject({
    status: 'accepted',
    receipt: { chat: { operationId: chat.operationId } },
    mutation: { requestId: REQUEST_A, replayed: true }
  })
  // Replay returns the original admission without creating a second submission for the same operation ID.
  const journal = await readTestHostJournal(current.host, CHAT)
  expect(
    journal.submissions.filter((entry) => entry.clientMessageId === chat.operationId)
  ).toHaveLength(1)
})

it('a retry replays its receipt, refuses changed input, and sends nothing without a receipt', async () => {
  const { send, rig: current } = await start()
  const sent = receiptOf(await send(REQUEST_A, 'once'))
  const sendSpy = vi.spyOn(current.host, 'send')

  expect(resultOf(await send(REQUEST_A, 'once', { replayOnly: true }))).toMatchObject({
    receipt: { chat: { operationId: sent.chat.operationId } },
    mutation: { replayed: true }
  })
  expect(await send(REQUEST_A, 'different', { replayOnly: true })).toMatchObject({
    ok: false,
    error: { code: 'request_mismatch' }
  })
  // Another host, or one that evicted the receipt, has nothing to replay.
  expect(await send(REQUEST_B, 'once', { replayOnly: true })).toMatchObject({
    ok: false,
    error: { code: 'retry_not_replayable' }
  })
  expect(sendSpy).not.toHaveBeenCalled()
  expect(await inputsFor(current, sent.chat.operationId)).toBe(1)
})

it('evicts only completed receipts, oldest completion first, and a wait after says unproven', async () => {
  const { send, agentWait, db } = await start()
  const caller = db.mutationReceipts.getOrCreateLocalMutationCallerFingerprint()
  receiptOf(await send(REQUEST_A, 'admitted first'))
  receiptOf(await send(REQUEST_B, 'admitted second'))
  const setUpdated = (requestId: string, at: string) =>
    db.db
      .prepare(
        `UPDATE mutation_receipts SET updated_at = datetime('now', ?) WHERE caller_fingerprint = ? AND request_id = ?`
      )
      .run(at, caller, requestId)
  // The later-admitted send finished earlier.
  setUpdated(REQUEST_A, '-1 day')
  setUpdated(REQUEST_B, '-20 days')
  const count = () =>
    Number(db.db.prepare('SELECT receipt_count AS n FROM mutation_receipt_ledger').get()?.n)
  // An old unresolved row and enough newer completed rows to fill the ledger.
  db.db
    .prepare(
      `INSERT INTO mutation_receipts (caller_fingerprint, request_id, method, payload_hash, state, updated_at)
       VALUES ('other-caller', 'old-pending', 'agent.send', 'hash', 'pending', datetime('now', '-40 days'))`
    )
    .run()
  db.db
    .prepare(
      `WITH RECURSIVE n(value) AS (VALUES (1) UNION ALL SELECT value + 1 FROM n WHERE value < ?)
       INSERT INTO mutation_receipts (caller_fingerprint, request_id, method, payload_hash, state, receipt, updated_at)
       SELECT 'other-caller', printf('filler_%05d', value), 'agent.send', 'hash', 'completed', 'null',
              datetime('now', '-10 days')
       FROM n`
    )
    .run(MUTATION_RECEIPT_MAX_ROWS - count())
  expect(count()).toBe(MUTATION_RECEIPT_MAX_ROWS)

  // A new send makes room by evicting the oldest completions: the second send, not the first.
  receiptOf(await send(REQUEST_C, 'makes room'))

  expect(db.mutationReceipts.getMutationReceipt(caller, REQUEST_B)).toBeUndefined()
  expect(db.mutationReceipts.getMutationReceipt(caller, REQUEST_A)?.state).toBe('completed')
  expect(db.mutationReceipts.getMutationReceipt('other-caller', 'old-pending')?.state).toBe(
    'pending'
  )
  expect(await agentWait(REQUEST_B)).toMatchObject({
    status: 'unproven',
    reason: 'receipt_unavailable'
  })
  expect(await send(REQUEST_B, 'admitted second', { replayOnly: true })).toMatchObject({
    ok: false,
    error: { code: 'retry_not_replayable' }
  })

  // Age eviction also takes only completed rows.
  setUpdated(REQUEST_A, '-31 days')
  receiptOf(await send('3a9c6c31-9e3a-4eb1-8a7f-6c5d4e3f2a1b', 'after a month'))
  expect(db.mutationReceipts.getMutationReceipt(caller, REQUEST_A)).toBeUndefined()
  expect(db.mutationReceipts.getMutationReceipt('other-caller', 'old-pending')?.state).toBe(
    'pending'
  )
})

it('epoch fencing refuses an unadmitted retry after rewind, but replays an admitted send whose reply was lost', async () => {
  const { send, restart, runtime, rig: current } = await start('codex', undefined, true)

  // Case 1: Crash after checkpoint, before chat admission -> rewind changes epoch -> retry must refuse and send nothing.
  vi.spyOn(current.host, 'send').mockRejectedValueOnce(new Error('crash before admission'))
  expect((await send(REQUEST_A, 'never enter rewound chat')).ok).toBe(false)
  const db1 = runtime.parts.orchestration.getOrchestrationDb()
  const pendingA = db1.mutationReceipts.getMutationReceipt(
    db1.mutationReceipts.getOrCreateLocalMutationCallerFingerprint(),
    REQUEST_A
  )
  expect(pendingA?.state).toBe('pending')
  const checkpointA: AgentSendReceipt = JSON.parse(pendingA?.receipt ?? 'null')
  expect(await inputsFor(current, checkpointA.chat.operationId)).toBe(0)

  // Simulate rewind updating context_boundary (> 1 changes the conversation's public epoch).
  await restart(() =>
    withTestAgentSessionDatabase(current.root, (sql) => {
      expect(
        sql
          .prepare(
            'UPDATE journal_chat_state SET context_boundary = MAX(2, last_sequence + 2) WHERE session_id = ?'
          )
          .run(CHAT).changes
      ).toBeGreaterThan(0)
    })
  )

  const refusedRetry = resultOf<AgentSendResult>(
    await send(REQUEST_A, 'never enter rewound chat', { replayOnly: true })
  )
  expect(refusedRetry).toMatchObject({
    status: 'refused',
    code: 'agent_session_operation_invalid'
  })
  expect(await inputsFor(current, checkpointA.chat.operationId)).toBe(0)

  // Case 2: Reply lost AFTER admission -> rewind changes epoch -> retry must replay original accepted receipt.
  const realSend = current.host.send
  vi.spyOn(current.host, 'send').mockImplementationOnce(async (caller, params) => {
    await realSend(caller, params)
    throw new Error('reply lost after admission')
  })
  expect((await send(REQUEST_B, 'already admitted before rewind')).ok).toBe(false)
  const db2 = runtime.parts.orchestration.getOrchestrationDb()
  const pendingB = db2.mutationReceipts.getMutationReceipt(
    db2.mutationReceipts.getOrCreateLocalMutationCallerFingerprint(),
    REQUEST_B
  )
  expect(pendingB?.state).toBe('pending')
  const checkpointB: AgentSendReceipt = JSON.parse(pendingB?.receipt ?? 'null')
  expect(await inputsFor(current, checkpointB.chat.operationId)).toBe(1)

  await restart(() =>
    withTestAgentSessionDatabase(current.root, (sql) => {
      expect(
        sql
          .prepare(
            'UPDATE journal_chat_state SET context_boundary = MAX(4, last_sequence + 4) WHERE session_id = ?'
          )
          .run(CHAT).changes
      ).toBeGreaterThan(0)
    })
  )

  const replayed = resultOf<AgentSendResult>(
    await send(REQUEST_B, 'already admitted before rewind', { replayOnly: true })
  )
  expect(replayed).toMatchObject({
    status: 'accepted',
    receipt: { chat: { operationId: checkpointB.chat.operationId } }
  })
  const journal = await readTestHostJournal(current.host, CHAT)
  expect(
    journal.submissions.filter((entry) => entry.clientMessageId === checkpointB.chat.operationId)
  ).toHaveLength(1)
})

it('agent.read skips a refused send returned to a waiting card after a restart while keeping intentional repeats', async () => {
  const { send, dispatch, restart, rig: current } = await start('codex', undefined, true)
  const read = async (limit?: number) =>
    resultOf<AgentReadResult>(
      await dispatch('agent.read', { id: ADDRESS, ...(limit !== undefined ? { limit } : {}) })
    )
  const answer = async (clientMessageId: string, turnId: string, text: string) => {
    await current.settleAccepted(clientMessageId, turnId)
    await writeTurn(current, clientMessageId, turnId, 'running')
    current.providerEvents().appendItem(
      { provider: 'codex', threadId: HOST_TEST_THREAD, turnId, ordinal: 1 },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
      {
        turnScope: {
          kind: 'turn',
          turnItemId: agentJournalItemKey({
            provider: 'codex',
            threadId: HOST_TEST_THREAD,
            turnId,
            ordinal: 0
          })
        }
      }
    )
    await current.host.flushStreamedEvents(CHAT)
    await writeTurn(current, clientMessageId, turnId, 'completed', 'success')
  }

  const first = receiptOf(await send(REQUEST_A, 'first'))
  await eventually(async () =>
    expect((await current.submission(first.chat.operationId))?.handedOverAt).toBeDefined()
  )
  await answer(first.chat.operationId, 'turn-1', 'one')

  await current.host.close(CHAT, 'evict')
  const releaseStart = current.holdNextStart()
  const recovered = receiptOf(await send(REQUEST_B, 'recover me'))
  await eventually(() => expect(current.starts).toHaveBeenCalledTimes(2))
  const restarting = restart()
  releaseStart()
  await restarting

  expect(await current.submission(recovered.chat.operationId)).toMatchObject({
    dispatchState: 'rejected',
    keptAsQueuedMessageId: recovered.chat.operationId
  })
  expect(await read(10)).toMatchObject({
    entries: [
      { kind: 'message', role: 'user', text: 'first' },
      { kind: 'message', role: 'assistant', text: 'one' }
    ],
    limited: false,
    state: 'done'
  })

  expect(await current.resume()).toMatchObject({ ok: true })
  const handoff = await handoffOf(current, recovered.chat.operationId)
  await answer(handoff, 'turn-2', 'two')
  expect(await read(4)).toMatchObject({
    entries: [
      { kind: 'message', role: 'user', text: 'first' },
      { kind: 'message', role: 'assistant', text: 'one' },
      { kind: 'message', role: 'user', text: 'recover me' },
      { kind: 'message', role: 'assistant', text: 'two' }
    ],
    limited: false,
    state: 'done'
  })

  const repeat = receiptOf(await send(REQUEST_C, 'recover me'))
  await eventually(async () =>
    expect((await current.submission(repeat.chat.operationId))?.handedOverAt).toBeDefined()
  )
  await answer(repeat.chat.operationId, 'turn-3', 'three')
  expect(await read(10)).toMatchObject({
    entries: [
      { kind: 'message', role: 'user', text: 'first' },
      { kind: 'message', role: 'assistant', text: 'one' },
      { kind: 'message', role: 'user', text: 'recover me' },
      { kind: 'message', role: 'assistant', text: 'two' },
      { kind: 'message', role: 'user', text: 'recover me' },
      { kind: 'message', role: 'assistant', text: 'three' }
    ],
    limited: false,
    state: 'done'
  })
})

it('ifConversation guards immediate, queued, manual, recovered, and moved sends across /clear and rewind', async () => {
  const { send, dispatch, agentWait, restart, rig: current } = await start('codex', undefined, true)
  const readToken = async () =>
    resultOf<AgentReadResult>(await dispatch('agent.read', { id: ADDRESS })).conversationToken!
  const clear = async () => expect(await clearChat(current)).toMatchObject({ ok: true })
  const refusedWait = {
    status: 'refused',
    reason: 'conversation_changed',
    message: AGENT_CONVERSATION_CHANGED_MESSAGE
  }
  const sqlUpdate = (stmt: string) =>
    restart(() =>
      withTestAgentSessionDatabase(current.root, (sql) => {
        sql.prepare(stmt).run(CHAT)
      })
    )
  const finishQueued = async (operationId: string, turn: string) => {
    const handoff = await handoffOf(current, operationId)
    await current.settleAccepted(handoff, turn)
    await writeTurn(current, handoff, turn, 'completed', 'success')
  }

  const initial = await readToken()
  expect(initial).toMatch(/^conv-v1:[0-9a-f]{64}$/)

  const firstTurn = await liveTurn(current, 'turn-1')
  const okQueued = receiptOf(await send(REQUEST_A, 'queued ok', { ifConversation: initial }))
  expect(okQueued.delivery).toBe('admitted_queued')
  await writeTurn(current, firstTurn, 'turn-1', 'completed', 'success')
  await finishQueued(okQueued.chat.operationId, 'turn-2')
  expect(await agentWait(REQUEST_A)).toMatchObject({ status: 'done', outcome: 'success' })
  expect(await readToken()).toBe(initial)

  const secondTurn = await liveTurn(current, 'turn-3')
  const staleQueued = receiptOf(await send(REQUEST_B, 'drop on clear', { ifConversation: initial }))
  await writeTurn(current, secondTurn, 'turn-3', 'completed', 'failure')
  await clear()
  const afterClear = await readToken()
  expect(afterClear).not.toBe(initial)
  expect(await agentWait(REQUEST_B)).toMatchObject(refusedWait)

  const callsBeforeManual = current.dispatch.mock.calls.length
  expect(await current.sendNow(staleQueued.chat.operationId)).toMatchObject({
    ok: false,
    refusal: { message: AGENT_CONVERSATION_CHANGED_MESSAGE }
  })
  expect(current.dispatch.mock.calls.length).toBe(callsBeforeManual)
  expect(await current.drafts()).toEqual([])

  // Edited guarded card stays unproven/edited after withdrawal; stale steer ahead of a plain card withdraws only itself.
  const editTurn = await liveTurn(current, 'turn-edit')
  const editedReq = '6d2f9f64-c163-41e4-d3a2-9f8071625de4'
  const editedGuarded = receiptOf(
    await send(editedReq, 'before edit', { ifConversation: afterClear })
  )
  await current.host.queued.queuedMessageEditHold(QUEUED_RIG_CALLER, {
    sessionId: CHAT,
    messageId: editedGuarded.chat.operationId,
    editId: hostTestOperationId(),
    action: 'acquire',
    expectedBodyFingerprint: editedGuarded.chat.fingerprint
  })
  const steerReq = '7e3a0a75-d274-42f5-e4b3-a09182736ef5'
  const plainReq = '8f4b1b86-e385-4306-f5c4-b1a293847fa6'
  const staleSteer = receiptOf(
    await send(steerReq, 'stale steer', { now: true, ifConversation: afterClear })
  )
  expect(staleSteer.delivery).toBe('admitted_queued')
  const plainLater = receiptOf(await send(plainReq, 'plain after steer'))
  await writeTurn(current, editTurn, 'turn-edit', 'completed', 'success')
  await clear()
  // A fresh person send lifts the /clear pause while editedGuarded's edit hold keeps staleSteer queued.
  const liftId = await current.workingSend({ personsMessage: true })
  await current.settleAccepted(liftId, 'turn-after-clear')
  await writeTurn(current, liftId, 'turn-after-clear', 'running')
  expect((await current.drafts()).map((c) => c.messageId)).toContain(staleSteer.chat.operationId)
  expect(await current.sendNow(plainLater.chat.operationId)).toMatchObject({ ok: true })
  expect((await current.drafts()).map((c) => c.messageId)).not.toContain(
    staleSteer.chat.operationId
  )
  expect(await agentWait(steerReq)).toMatchObject(refusedWait)
  await writeTurn(current, liftId, 'turn-after-clear', 'completed', 'success')
  await finishQueued(plainLater.chat.operationId, 'turn-plain')
  expect(await agentWait(plainReq)).toMatchObject({ status: 'done', outcome: 'success' })
  const ef = {
    messageId: editedGuarded.chat.operationId,
    text: 'after edit',
    expectedBodyFingerprint: editedGuarded.chat.fingerprint
  }
  await current.host.queued.queuedMessageUpdate(QUEUED_RIG_CALLER, {
    ...ef,
    envelope: current.envelope(ef, 'agentSession.queuedMessageUpdate', hostTestOperationId())
  })
  expect(await agentWait(editedReq)).toMatchObject({ status: 'unproven', reason: 'edited' })
  await current.sendNow(editedGuarded.chat.operationId)
  expect(await agentWait(editedReq)).toMatchObject({ status: 'unproven', reason: 'edited' })
  const afterThirdClear = await readToken()

  expect(
    resultOf<AgentSendResult>(await send(REQUEST_C, 'stale immediate', { ifConversation: initial }))
  ).toMatchObject({
    status: 'refused',
    code: AGENT_CONVERSATION_REFUSAL_CODES.conversationChanged,
    message: AGENT_CONVERSATION_CHANGED_MESSAGE
  })
  expect(await agentWait(REQUEST_C)).toMatchObject(refusedWait)
  expect(
    resultOf<AgentSendResult>(
      await send(REQUEST_A, 'queued ok', { ifConversation: initial, replayOnly: true })
    )
  ).toMatchObject({
    status: 'accepted',
    receipt: { requestId: REQUEST_A, chat: { operationId: okQueued.chat.operationId } }
  })

  // A rewind right behind an accepted guarded send must not carry it into the rewound chat.
  const racedReq = '9a5c2c97-f496-4417-a6d5-c2b3a4958ab7'
  const raced = receiptOf(await send(racedReq, 'raced', { ifConversation: afterThirdClear }))
  expect(await rewindRefusalMessage(current, liftId, raced.chat.epoch)).toBe(
    'agent_session_rewind:busy'
  )
  await current.settleAccepted(raced.chat.operationId, 'turn-raced')
  await writeTurn(current, raced.chat.operationId, 'turn-raced', 'completed', 'success')

  // Restart-recovered guarded send (`holdUnsent`) keeps its token and withdraws on resume after /clear.
  const requestRecover = '3a9c6c31-9e30-4eb1-a07f-6c5d4e3f2ab1'
  await current.host.close(CHAT, 'evict')
  const startsBefore = current.starts.mock.calls.length
  const releaseStart = current.holdNextStart()
  const recovered = receiptOf(
    await send(requestRecover, 'drop on recovered clear', { ifConversation: afterThirdClear })
  )
  await eventually(() => expect(current.starts).toHaveBeenCalledTimes(startsBefore + 1))
  const restarting = restart()
  releaseStart()
  await restarting
  expect(await current.drafts()).toMatchObject([{ messageId: recovered.chat.operationId }])
  await clear()
  const afterSecondClear = await readToken()
  expect(afterSecondClear).not.toBe(afterThirdClear)
  const callsBeforeResume = current.dispatch.mock.calls.length
  expect(await current.resume()).toMatchObject({ ok: true })
  await eventually(async () => expect(await current.drafts()).toEqual([]))
  expect(current.dispatch.mock.calls.length).toBe(callsBeforeResume)
  expect(await agentWait(requestRecover)).toMatchObject(refusedWait)

  await sqlUpdate(
    'UPDATE journal_chat_state SET queue_clear_sequence = queue_clear_sequence + 1 WHERE session_id = ?'
  )
  const afterLocalRewind = await readToken()
  expect(afterLocalRewind).not.toBe(afterSecondClear)
  await sqlUpdate(
    'UPDATE journal_chat_state SET context_boundary = MAX(4, last_sequence + 4) WHERE session_id = ?'
  )
  expect(await readToken()).not.toBe(afterLocalRewind)
})
