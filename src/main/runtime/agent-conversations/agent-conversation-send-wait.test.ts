import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import type { AgentJournalTurnLifecycleState } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnOutcome } from '../../../shared/agent-status/lifecycle/agent-turn-outcome'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { structuredAgentSessionMessageSendMutation } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type {
  AgentSendReceipt,
  AgentSendResult,
  AgentWaitResult
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  HOST_TEST_THREAD,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { readTestHostJournal } from '../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import { withTestAgentSessionDatabase } from '../agent-session/records/agent-session-record-store-persistence.test-fixture'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { createOrchestrationRpcHarness } from '../rpc/methods/orchestration/rpc-test-harness'
import { RpcDispatcher } from '../rpc/dispatcher'
import type { RpcResponse } from '../rpc/core'
import type { RpcDispatchStreamingOptions } from '../rpc/dispatch/dispatcher-stream-options'
import { AGENT_CONVERSATION_METHODS } from '../rpc/methods/agent-conversations/agent-conversation-methods'
import {
  AGENT_WAIT_LONG_POLL_CAP,
  classifyRuntimeLongPoll,
  LONG_POLL_CAP
} from '../rpc/server/runtime-rpc-long-poll'
import { MAX_RUNTIME_RPC_CONNECTIONS } from '../rpc/transports/unix-socket-transport'
import { MUTATION_RECEIPT_MAX_ROWS } from '../orchestration/db/mutation-receipts/mutation-receipt-capacity'
import { CHAT, liveTurn, writeTurn } from './agent-conversation-send-wait-turns.test-fixture'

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

async function start(agent: 'codex' | 'claude' = 'codex') {
  directory = mkdtempSync(join(tmpdir(), 'orca-agent-send-'))
  const current = await createQueuedMessageTestRig({
    sessionId: CHAT,
    ...(agent === 'claude' ? { agent } : {})
  })
  rig = current
  setStructuredAgentSessionHost(current.host)
  const state = h.setup(false, null, join(directory, 'orchestration.sqlite'))
  vi.spyOn(state.runtime.bots, 'list').mockReturnValue([])
  vi.spyOn(state.runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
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
  const send = (requestId: string, text: string, options: { now?: true; replayOnly?: true } = {}) =>
    dispatch(
      'agent.send',
      { id: ADDRESS, text, ...(options.now ? { now: true } : {}) },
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

/** The submission the chat handed the card over as, once it has. */
async function handoffOf(current: QueuedMessageTestRig, draftId: string): Promise<string> {
  let id = ''
  await eventually(async () => {
    id = await current.handoffId(draftId)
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
  const fingerprint = db.getOrCreateLocalMutationCallerFingerprint()
  const realSend = current.host.send
  const seen: { operationId: string; pending: unknown }[] = []
  vi.spyOn(current.host, 'send').mockImplementation(async (caller, params) => {
    const row = db.getMutationReceipt(fingerprint, REQUEST_A)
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

it('refuses a terminal agent before anything is woken or written', async () => {
  const { dispatch, db, rig: current } = await start()
  const terminalAgent = testOrcaSessionId('0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d')
  vi.spyOn(agentHookServer, 'isTerminalAgentId').mockResolvedValue(true)
  const sendSpy = vi.spyOn(current.host, 'send')

  const response = await dispatch(
    'agent.send',
    { id: `orca_session_id:${terminalAgent}`, text: 'hello' },
    { orchestrationRequestId: REQUEST_A }
  )

  expect(response).toMatchObject({
    ok: false,
    error: { code: 'agent_terminal_unsupported', data: { effectsApplied: false } }
  })
  expect(sendSpy).not.toHaveBeenCalled()
  // Refused before effects, so no receipt is kept for a retry to replay.
  expect(db.getMutationReceipt(db.getOrCreateLocalMutationCallerFingerprint(), REQUEST_A)).toBe(
    undefined
  )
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
    await current.host.queuedMessageUpdate(QUEUED_RIG_CALLER, {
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
  // Accepted with no record of the turn it joined: its planned scope alone is no proof.
  await current.settleAccepted(plannedHandoff, 'steer-one-echo')
  expect((await agentWait(REQUEST_A)).status).toBe('timed_out')

  const joined = receiptOf(await send(REQUEST_B, 'steer two', { now: true }))
  const joinedHandoff = await handoffOf(current, joined.chat.operationId)
  const turn = {
    provider: 'codex' as const,
    threadId: HOST_TEST_THREAD,
    turnId: 'person-turn',
    ordinal: 0
  }
  await current.host.settleLateDispatch({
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
  expect((await agentWait(REQUEST_A)).status).toBe('timed_out')
})

it('each kind of end gives its own verdict', async () => {
  const { send, agentWait, rig: current } = await start()
  const ends: [
    string,
    AgentJournalTurnLifecycleState,
    AgentJournalTurnOutcome | undefined,
    Record<string, unknown>
  ][] = [
    [REQUEST_A, 'interrupted', 'cancellation', { status: 'done', outcome: 'cancellation' }],
    [REQUEST_B, 'completed', 'superseded', { status: 'unproven', reason: 'superseded' }],
    [REQUEST_C, 'interrupted', undefined, { status: 'unproven', reason: 'interrupted' }]
  ]
  for (const [requestId, state, outcome, verdict] of ends) {
    const sent = receiptOf(await send(requestId, `message ${requestId}`))
    await eventually(async () =>
      expect((await current.submission(sent.chat.operationId))?.handedOverAt).toBeDefined()
    )
    await current.settleAccepted(sent.chat.operationId, `turn-${requestId}`)
    await writeTurn(current, sent.chat.operationId, `turn-${requestId}`, 'running')
    await writeTurn(current, sent.chat.operationId, `turn-${requestId}`, state, outcome)
    expect(await agentWait(requestId)).toMatchObject(verdict)
  }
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

it('wait uses the admitted command fingerprint', async () => {
  const { send, agentWait, restart, rig: current } = await start()
  const sent = receiptOf(await send(REQUEST_A, 'answer this'))
  await eventually(async () =>
    expect((await current.submission(sent.chat.operationId))?.handedOverAt).toBeDefined()
  )
  await current.settleAccepted(sent.chat.operationId, 'fingerprint-turn')
  await writeTurn(current, sent.chat.operationId, 'fingerprint-turn', 'completed', 'success')

  expect(await agentWait(REQUEST_A)).toMatchObject({ status: 'done', outcome: 'success' })

  // Replace the admission hash with the valid hash of the same text sent using --now.
  const { envelope } = structuredAgentSessionMessageSendMutation({
    sessionId: CHAT,
    clientOperationId: sent.chat.operationId,
    expectedRuntimeFence: sent.chat.fence,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'answer this' }] }
  })
  await withTestAgentSessionDatabase(current.root, (db) =>
    expect(
      db
        .prepare(
          'UPDATE agent_session_command_receipts SET fingerprint=? WHERE operation_id=? AND fingerprint<>?'
        )
        .run(envelope.payloadFingerprint, sent.chat.operationId, envelope.payloadFingerprint)
        .changes
    ).toBe(1)
  )
  await restart()

  expect(await agentWait(REQUEST_A)).toMatchObject({
    status: 'unproven',
    reason: 'admission_mismatch'
  })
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
  const row = db.getMutationReceipt(db.getOrCreateLocalMutationCallerFingerprint(), REQUEST_A)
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

it('a lone /compact compacts the chat, or is refused by its command gate; /compact text stays text', async () => {
  const { send, agentWait, rig: current } = await start()
  const bodyOf = async (id: string) => {
    await eventually(async () => expect((await current.submission(id))?.handedOverAt).toBeDefined())
    const { items } = await readTestHostJournal(current.host, CHAT)
    return items.find((item) => item.itemId === agentJournalSubmissionKey(id))?.body
  }
  const sent = receiptOf(await send(REQUEST_A, '/Compact'))
  expect(await bodyOf(sent.chat.operationId)).toMatchObject({ command: { name: 'compact' } })
  await eventually(() => expect(current.compact).toHaveBeenCalledTimes(1))
  current.finishCompact()
  await current.host.flushStreamedEvents(CHAT)
  expect(await agentWait(REQUEST_A)).toMatchObject({ status: 'done', outcome: 'success' })

  // Background tasks and no turn: the composer's gate refuses it, rather than a bare /compact row.
  const { clientDelivery } = current.host.collaboratorsForTests()
  vi.spyOn(clientDelivery, 'childWorkOpen').mockReturnValue(true)
  const refused = resultOf<AgentSendResult>(await send(REQUEST_C, '/compact'))
  expect(refused.status === 'refused' && refused.message).toMatch(/^Wait for background tasks/)

  const prose = receiptOf(await send(REQUEST_B, '/compact is what I meant'))
  expect(await bodyOf(prose.chat.operationId)).not.toHaveProperty('command')
  expect(current.compact).toHaveBeenCalledTimes(1)
})

// Claude runs a user's own /new command, so only its dispatch can tell a built-in reset apart.
it.each([
  ['codex', '/new', ' /clear'],
  ['claude', '/clear', '/new']
] as const)('a bare /clear on a %s chat is refused before admission', async (agent, bare, text) => {
  const { send, rig: current } = await start(agent)
  for (const [refused, options] of [
    ['/CLEAR  \n', {}],
    [bare, { now: true }]
  ] as const) {
    expect(await send(REQUEST_A, refused, options)).toMatchObject({
      error: { code: 'agent_unavailable', data: { effectsApplied: false } }
    })
  }
  // No receipt was kept, so the same request ID is free for new text.
  const sent = receiptOf(await send(REQUEST_A, text))
  const { submissions } = await readTestHostJournal(current.host, CHAT)
  expect(submissions.map((entry) => entry.clientMessageId)).toEqual([sent.chat.operationId])
})

it('a pending /compact admitted as text replays as text after a restart', async () => {
  const { send, restart, db, rig: current } = await start()
  vi.spyOn(current.host.deps.agents, 'capabilities').mockReturnValue(null)
  const realSend = current.host.send
  vi.spyOn(current.host, 'send').mockImplementationOnce(async (caller, params) => {
    await realSend(caller, params)
    throw new Error('connection to the chat lost')
  })
  expect((await send(REQUEST_A, '/compact')).ok).toBe(false)
  const row = db.getMutationReceipt(db.getOrCreateLocalMutationCallerFingerprint(), REQUEST_A)
  const { chat }: AgentSendReceipt = JSON.parse(row?.receipt ?? 'null')
  vi.restoreAllMocks()
  await restart()

  expect(resultOf(await send(REQUEST_A, '/compact', { replayOnly: true }))).toMatchObject({
    status: 'accepted',
    receipt: { chat: { operationId: chat.operationId, fingerprint: chat.fingerprint } }
  })
  const { submissions } = await readTestHostJournal(current.host, CHAT)
  expect(submissions.filter((entry) => entry.clientMessageId === chat.operationId)).toHaveLength(1)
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
  const caller = db.getOrCreateLocalMutationCallerFingerprint()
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

  expect(db.getMutationReceipt(caller, REQUEST_B)).toBeUndefined()
  expect(db.getMutationReceipt(caller, REQUEST_A)?.state).toBe('completed')
  expect(db.getMutationReceipt('other-caller', 'old-pending')?.state).toBe('pending')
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
  expect(db.getMutationReceipt(caller, REQUEST_A)).toBeUndefined()
  expect(db.getMutationReceipt('other-caller', 'old-pending')?.state).toBe('pending')
})

it('waits as a long poll, subscribed before it reads, and lets go on every exit', async () => {
  expect(classifyRuntimeLongPoll({ id: 'x', authToken: 't', method: 'agent.wait' })).toBe(
    'agent-wait'
  )
  const { send, agentWait, dispatch, rig: current } = await start()
  const person = await liveTurn(current, 'person-turn')
  const sent = receiptOf(await send(REQUEST_A, 'queued'))
  const order: string[] = []
  let live = 0
  const completions = current.host.subscribeTurnCompletions
  vi.spyOn(current.host, 'subscribeTurnCompletions').mockImplementation((subscriber) => {
    order.push('subscribe')
    live += 1
    const stop = completions(subscriber)
    return () => {
      live -= 1
      stop()
    }
  })
  const observe = current.host.observeConversationPublications
  vi.spyOn(current.host, 'observeConversationPublications').mockImplementation((id, observer) => {
    live += 1
    const stop = observe(id, observer)
    return () => {
      live -= 1
      stop()
    }
  })
  const reads = current.host.journalReads
  let windowRead = Promise.withResolvers<void>()
  const journalReads = vi.spyOn(current.host, 'journalReads').mockImplementation(async (id) => {
    order.push('read')
    const journal = await reads(id)
    return {
      ...journal,
      operationWindow: async (anchors, options) => {
        const window = await journal.operationWindow(anchors, options)
        windowRead.resolve()
        return window
      }
    }
  })
  // Ending a wait mid-read cuts the read short (`unproven`), so each exit waits until the read has
  // landed. Racing the pending wait keeps an early exit a failed assertion instead of a hang.
  const readLanded = async (pending: Promise<unknown>): Promise<void> => {
    await Promise.race([windowRead.promise, pending])
    windowRead = Promise.withResolvers<void>()
  }

  // Timeout. The clock stands still until the read has landed, so a slow runner can't let the
  // deadline abort the read first.
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const timedOut = agentWait(REQUEST_A, 30)
  await readLanded(timedOut)
  await vi.advanceTimersByTimeAsync(30)
  expect((await timedOut).status).toBe('timed_out')
  vi.useRealTimers()
  expect(order[0]).toBe('subscribe')
  expect(live).toBe(0)

  // Abort: the client went away.
  const controller = new AbortController()
  const aborted = dispatch(
    'agent.wait',
    { requestId: REQUEST_A, timeoutMs: 60_000 },
    {},
    { signal: controller.signal }
  )
  await readLanded(aborted)
  expect(live).toBe(2)
  controller.abort()
  expect(resultOf<AgentWaitResult>(await aborted).status).toBe('timed_out')
  expect(live).toBe(0)

  // Error: the journal can't be read. The long deadline means only the failed read can end it.
  journalReads.mockRejectedValueOnce(new Error('journal unreadable'))
  expect(await agentWait(REQUEST_A, 60_000)).toMatchObject({
    status: 'unproven',
    reason: 'unread'
  })
  expect(live).toBe(0)

  // Done: answered as soon as the read lands, so the long deadline is never reached.
  await writeTurn(current, person, 'person-turn', 'completed', 'success')
  const handoff = await handoffOf(current, sent.chat.operationId)
  await current.settleAccepted(handoff, 'queued-turn')
  await writeTurn(current, handoff, 'queued-turn', 'completed', 'success')
  expect((await agentWait(REQUEST_A, 60_000)).status).toBe('done')
  expect(live).toBe(0)

  // The server bounds the wait.
  expect(await dispatch('agent.wait', { requestId: REQUEST_A, timeoutMs: 600_001 })).toMatchObject({
    ok: false,
    error: { code: 'invalid_argument' }
  })
})

it('epoch fencing refuses an unadmitted retry after rewind, but replays an admitted send whose reply was lost', async () => {
  const { send, restart, runtime, rig: current } = await start()

  // Case 1: Crash after checkpoint, before chat admission -> rewind changes epoch -> retry must refuse and send nothing.
  vi.spyOn(current.host, 'send').mockRejectedValueOnce(new Error('crash before admission'))
  expect((await send(REQUEST_A, 'never enter rewound chat')).ok).toBe(false)
  const db1 = runtime.getOrchestrationDb()
  const pendingA = db1.getMutationReceipt(
    db1.getOrCreateLocalMutationCallerFingerprint(),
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
  const db2 = runtime.getOrchestrationDb()
  const pendingB = db2.getMutationReceipt(
    db2.getOrCreateLocalMutationCallerFingerprint(),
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

it('reports a provider-refused queued card as refused, not still queued', async () => {
  const { send, agentWait, rig: current } = await start()
  const person = await liveTurn(current, 'busy-turn')
  const sent = receiptOf(await send(REQUEST_A, 'queued then refused'))
  expect(sent.delivery).toBe('admitted_queued')

  // Finish the blocking turn so the queued card hands off, then reject it at the provider.
  await writeTurn(current, person, 'busy-turn', 'completed', 'success')
  const handoff = await handoffOf(current, sent.chat.operationId)
  await current.settleRejected(handoff, 'Provider rejected queued prompt')

  expect(await agentWait(REQUEST_A)).toMatchObject({
    status: 'refused',
    reason: 'rejected_before_turn'
  })
})

it('completes the orchestration receipt once, rejects non-UUID send IDs, and keeps no DB on receipt miss', async () => {
  const { send, dispatch, db, runtime, rig: current } = await start()

  // Reject non-UUID orchestrationRequestId on agent.send just as agent.wait does.
  expect(
    await dispatch(
      'agent.send',
      { id: ADDRESS, text: 'bad id' },
      { orchestrationRequestId: 'job-42' }
    )
  ).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })

  // Complete the durable orchestration receipt exactly once per fresh accepted send.
  const completeSpy = vi.spyOn(db, 'completeMutationReceipt')
  const sent = receiptOf(await send(REQUEST_A, 'single receipt write'))
  expect(completeSpy).toHaveBeenCalledTimes(1)

  // CLI sends carry personal provenance so restart/startup-failure recovery keeps them as drafts.
  const submission = await current.submission(sent.chat.operationId)
  expect(submission?.source?.kind).toBe('user')

  // A receipt miss on a profile with no orchestration DB returns receipt_unavailable without opening one.
  vi.spyOn(runtime, 'getExistingOrchestrationDbForReceipts').mockReturnValueOnce(null)
  const getDbSpy = vi.spyOn(runtime, 'getOrchestrationDb')
  const getReceiptDbSpy = vi.spyOn(runtime, 'getOrchestrationDbForReceipts')
  expect(
    resultOf<AgentWaitResult>(await dispatch('agent.wait', { requestId: REQUEST_B, timeoutMs: 50 }))
  ).toMatchObject({ status: 'unproven', reason: 'receipt_unavailable' })
  // A local replay-only retry miss also does not open/create an orchestration DB.
  vi.spyOn(runtime, 'getExistingOrchestrationDbForReceipts').mockReturnValueOnce(null)
  expect(await send(REQUEST_B, 'missing', { replayOnly: true })).toMatchObject({
    ok: false,
    error: { code: 'retry_not_replayable' }
  })
  // A fresh send to an unsupported terminal handle on a cold profile also opens no DB.
  vi.spyOn(runtime, 'getExistingOrchestrationDbForReceipts').mockReturnValueOnce(null)
  expect(
    await dispatch(
      'agent.send',
      { id: 'term_00000000-0000-0000-0000-000000000001', text: 'nope' },
      { orchestrationRequestId: REQUEST_C }
    )
  ).toMatchObject({ ok: false, error: { code: 'agent_terminal_handle' } })
  expect(getDbSpy).not.toHaveBeenCalled()
  expect(getReceiptDbSpy).not.toHaveBeenCalled()
})

it('preserves local short-RPC connection headroom and aborts queued receipt reads on disconnect or deadline', async () => {
  // Both long-poll pools combined must leave at least 16 connections for short RPCs.
  expect(
    MAX_RUNTIME_RPC_CONNECTIONS - (LONG_POLL_CAP + AGENT_WAIT_LONG_POLL_CAP)
  ).toBeGreaterThanOrEqual(16)

  const { send, dispatch, rig: current } = await start()
  receiptOf(await send(REQUEST_A, 'queued receipt abort'))

  let receiptSignal: AbortSignal | undefined
  vi.spyOn(current.store, 'readCommandReceipt').mockImplementationOnce(
    (_scope, _opId, options) =>
      new Promise((_resolve, reject) => {
        receiptSignal = options?.signal
        options?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true }
        )
      })
  )

  const controller = new AbortController()
  const waiting = dispatch(
    'agent.wait',
    { requestId: REQUEST_A, timeoutMs: 60_000 },
    {},
    { signal: controller.signal }
  )
  await vi.waitFor(() => expect(receiptSignal).toBeDefined())
  controller.abort()
  expect(receiptSignal?.aborted).toBe(true)
  expect(resultOf<AgentWaitResult>(await waiting)).toMatchObject({
    status: 'unproven',
    reason: 'unread'
  })
})

it('returns within the deadline under reader contention and propagates abort into host.currentWork', async () => {
  const { send, dispatch, rig: current } = await start()
  const sent = receiptOf(await send(REQUEST_A, 'contended running turn'))
  await eventually(async () =>
    expect((await current.submission(sent.chat.operationId))?.handedOverAt).toBeDefined()
  )
  await current.settleAccepted(sent.chat.operationId, 'contended-turn')
  await writeTurn(current, sent.chat.operationId, 'contended-turn', 'running')
  // A cold receipt read spawns a reader worker and can outlast the 120ms deadline before any verdict is read.
  await current.store.readCommandReceipt({ kind: 'global' }, sent.chat.operationId)

  // Case 1: Once the initial running verdict is read, block any subsequent read; deadline must still return promptly.
  const realReads = current.host.journalReads
  let readCalls = 0
  const readsSpy = vi.spyOn(current.host, 'journalReads').mockImplementation(async (id) => {
    readCalls += 1
    if (readCalls === 1) {
      return realReads(id)
    }
    return new Promise(() => {})
  })
  const timedOut = resultOf<AgentWaitResult>(
    // Room for the first read on a loaded runner; a deadline inside it is an honest `unproven`.
    await dispatch('agent.wait', { requestId: REQUEST_A, timeoutMs: 1_500 })
  )
  expect(timedOut).toMatchObject({ status: 'timed_out', stage: 'turn_running' })
  expect(readCalls).toBe(1)
  readsSpy.mockRestore()

  // Case 2: Aborting a wait while host.currentWork is in flight propagates AbortSignal and withdraws it.
  let workSignal: AbortSignal | undefined
  vi.spyOn(current.host, 'currentWork').mockImplementationOnce(
    (_id, options) =>
      new Promise((_resolve, reject) => {
        workSignal = options?.signal
        options?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true }
        )
      })
  )
  const controller = new AbortController()
  const aborted = dispatch(
    'agent.wait',
    { requestId: REQUEST_A, timeoutMs: 60_000 },
    {},
    { signal: controller.signal }
  )
  await vi.waitFor(() => expect(workSignal).toBeDefined())
  controller.abort()
  expect(workSignal?.aborted).toBe(true)
  expect(resultOf<AgentWaitResult>(await aborted)).toMatchObject({
    status: 'unproven',
    reason: 'unread'
  })
})

it('leaves a chat host install that outlasts the deadline or the caller', async () => {
  const { runtime, send, agentWait, dispatch } = await start()
  receiptOf(await send(REQUEST_A, 'cold host'))
  setStructuredAgentSessionHost(null)
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockReturnValue(new Promise(() => {}))
  const unread = { status: 'unproven', reason: 'unread', orcaSessionId: CHAT }
  expect(await agentWait(REQUEST_A, 50)).toMatchObject(unread)

  const caller = new AbortController()
  const params = { requestId: REQUEST_A, timeoutMs: 60_000 }
  const waiting = dispatch('agent.wait', params, {}, { signal: caller.signal })
  setImmediate(() => caller.abort())
  expect(resultOf<AgentWaitResult>(await waiting)).toMatchObject(unread)
})
