import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type {
  AgentSendReceipt,
  AgentSendResult
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { readTestHostJournal } from '../../native-chat/agent-session-journal/journal-observation.test-support'
import { createOrchestrationRpcHarness } from '../rpc/methods/orchestration/rpc-test-harness'
import { RpcDispatcher } from '../rpc/dispatcher'
import type { RpcResponse } from '../rpc/core'
import { AGENT_CONVERSATION_METHODS } from '../rpc/methods/agent-conversations/agent-conversation-methods'

const CHAT = testOrcaSessionId('6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f')
const ADDRESS = `orca_session_id:${CHAT}`
const REQUEST_A = '0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e'
const REQUEST_B = '1e7a4a1f-7c1e-4c9f-8e5d-4a3b2c1d0e9f'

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
  vi.restoreAllMocks()
})

async function start(agent?: 'claude') {
  directory = mkdtempSync(join(tmpdir(), 'orca-agent-send-clear-'))
  const current = await createQueuedMessageTestRig({
    sessionId: CHAT,
    ...(agent ? { agent } : {})
  })
  rig = current
  setStructuredAgentSessionHost(current.host)
  const state = h.setup(false, null, join(directory, 'orchestration.sqlite'))
  vi.spyOn(state.runtime.bots, 'list').mockReturnValue([])
  vi.spyOn(state.runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  const dispatcher = new RpcDispatcher({
    runtime: state.runtime,
    methods: AGENT_CONVERSATION_METHODS
  })
  let rpc = 0
  const send = (requestId: string, text: string, options: { now?: true } = {}) =>
    dispatcher.dispatch({
      id: `rpc-${++rpc}`,
      authToken: 'test-token',
      method: 'agent.send',
      params: { id: ADDRESS, text, ...(options.now ? { now: true } : {}) },
      orchestrationRequestId: requestId
    })
  return { ...state, rig: current, send }
}

function receiptOf(response: RpcResponse): AgentSendReceipt {
  if (!response.ok) {
    throw new Error(`${response.error.code}: ${response.error.message}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test reads agent.send result
  const result = response.result as AgentSendResult
  if (result.status !== 'accepted') {
    throw new Error(`send refused: ${result.message}`)
  }
  return result.receipt
}

it('refuses a bare /clear (and codex /new) before admission while keeping non-bare text', async () => {
  const { send, db, rig: current } = await start()
  const caller = db.getOrCreateLocalMutationCallerFingerprint()

  for (const [text, options] of [
    ['/clear', {}],
    ['/CLEAR  \n', {}],
    ['/clear', { now: true as const }],
    ['/new', {}]
  ] as const) {
    const response = await send(REQUEST_A, text, options)
    expect(response).toMatchObject({
      ok: false,
      error: { code: 'agent_unavailable', data: { effectsApplied: false } }
    })
    expect(db.getMutationReceipt(caller, REQUEST_A)).toBe(undefined)
  }
  expect((await readTestHostJournal(current.host, CHAT)).submissions).toHaveLength(0)

  // Leading whitespace and prose stay ordinary messages.
  const first = receiptOf(await send(REQUEST_A, ' /clear'))
  const second = receiptOf(await send(REQUEST_B, '/clear is what I meant'))
  const journal = await readTestHostJournal(current.host, CHAT)
  expect(
    journal.submissions.some((entry) => entry.clientMessageId === first.chat.operationId)
  ).toBe(true)
  expect(
    journal.submissions.some((entry) => entry.clientMessageId === second.chat.operationId) ||
      (await current.drafts()).some((card) => card.messageId === second.chat.operationId)
  ).toBe(true)
})

it('refuses a bare /clear on a claude chat before admission without waking or storing a receipt', async () => {
  const { send, db, rig: current } = await start('claude')
  const caller = db.getOrCreateLocalMutationCallerFingerprint()

  for (const [text, options] of [
    ['/clear', {}],
    ['/clear', { now: true as const }]
  ] as const) {
    const response = await send(REQUEST_A, text, options)
    expect(response).toMatchObject({
      ok: false,
      error: { code: 'agent_unavailable', data: { effectsApplied: false } }
    })
    expect(db.getMutationReceipt(caller, REQUEST_A)).toBe(undefined)
  }
  expect((await readTestHostJournal(current.host, CHAT)).submissions).toHaveLength(0)
})
