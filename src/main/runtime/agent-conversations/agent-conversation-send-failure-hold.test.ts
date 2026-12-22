import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import type {
  AgentSendReceipt,
  AgentSendResult
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { hostTestOperationId } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createOrchestrationRpcHarness } from '../rpc/methods/orchestration/rpc-test-harness'
import { RpcDispatcher } from '../rpc/dispatcher'
import type { RpcResponse } from '../rpc/core'
import { AGENT_CONVERSATION_METHODS } from '../rpc/methods/agent-conversations/agent-conversation-methods'
import { CHAT, liveTurn, writeTurn } from './agent-conversation-send-wait-turns.test-fixture'

// `orca agent send` after a failed turn: it keeps its place behind what the chat holds.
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

async function start() {
  directory = mkdtempSync(join(tmpdir(), 'orca-agent-send-hold-'))
  const current = await createQueuedMessageTestRig({ sessionId: CHAT })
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
  const send = (requestId: string, text: string, options: { now?: true; replayOnly?: true } = {}) =>
    dispatcher.dispatch({
      id: `rpc-${++rpc}`,
      authToken: 'test-token',
      method: 'agent.send',
      params: { id: `orca_session_id:${CHAT}`, text, ...(options.now ? { now: true } : {}) },
      orchestrationRequestId: requestId,
      ...(options.replayOnly
        ? { orchestrationContractVersion: ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION }
        : {})
    })
  /** Orca quits and starts again over the same orchestration database and chat records. */
  const restart = async (): Promise<void> => {
    await current.quitRestartHostProcess()
    setStructuredAgentSessionHost(current.host)
    h.reopenDatabase()
    dispatcher = new RpcDispatcher({ runtime: state.runtime, methods: AGENT_CONVERSATION_METHODS })
  }
  return { current, send, restart }
}

function receiptOf(response: RpcResponse): AgentSendReceipt {
  if (!response.ok) {
    throw new Error(`${response.error.code}: ${response.error.message}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agent.send answers with an AgentSendResult
  const result = response.result as AgentSendResult
  if (result.status !== 'accepted') {
    throw new Error(`send refused: ${result.message}`)
  }
  return result.receipt
}

/** The person presses Compact in the composer while the turn runs. */
async function composerCompact(current: QueuedMessageTestRig): Promise<string> {
  const id = hostTestOperationId()
  const fields = { command: 'compact', delivery: 'queue-if-active' }
  const queued = await current.host.conversationCommand(QUEUED_RIG_CALLER, {
    envelope: current.envelope(fields, 'agentSession.conversationCommand', id),
    command: 'compact',
    delivery: 'queue-if-active',
    userSend: true
  })
  expect(queued).toMatchObject({ ok: true, value: { queued: { messageId: id } } })
  return id
}

async function composerQueue(current: QueuedMessageTestRig, text: string): Promise<string> {
  const queued = await current.send(text, 'queue-if-active').result
  if (!queued.ok || !('queued' in queued.value)) {
    throw new Error(`expected ${text} to queue, got ${JSON.stringify(queued)}`)
  }
  return queued.value.queued.messageId
}

/** The person's Compact and follow-up wait behind a turn that then fails, as in the report. */
async function heldAfterFailure(current: QueuedMessageTestRig) {
  const person = await liveTurn(current, 'person-turn')
  const compact = await composerCompact(current)
  const followUp = await composerQueue(current, 'person follow-up')
  await writeTurn(current, person, 'person-turn', 'completed', 'failure')
  await current.host.wakeQueuedMessages.andDeliver(CHAT)
  expect(await current.queuePause()).toEqual({ reason: 'failed' })
  return { compact, followUp }
}

function delivered(current: QueuedMessageTestRig, text: string): number {
  return current.dispatch.mock.calls.filter(([call]) => JSON.stringify(call).includes(text)).length
}

async function queuedIds(current: QueuedMessageTestRig): Promise<string[]> {
  return (await current.drafts()).map((card) => card.messageId)
}

/** Ends the turn that took a card, so the drain may hand over the next one. */
async function endTurnOf(current: QueuedMessageTestRig, draftId: string, turnId: string) {
  let handoff = ''
  await eventually(async () => {
    handoff = await current.handoffId(draftId)
  })
  await current.settleAccepted(handoff, turnId)
  await writeTurn(current, handoff, turnId, 'completed', 'success')
}

it('waits behind the held Compact and follow-up, then runs after them once Resume releases the queue', async () => {
  const { current, send } = await start()
  const { compact, followUp } = await heldAfterFailure(current)

  const receipt = receiptOf(await send('0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e', 'agent follow-up'))
  expect(receipt).toMatchObject({ delivery: 'admitted_queued', heldBy: 'failed_turn' })
  const agentCard = receipt.chat.operationId
  await current.host.wakeQueuedMessages.andDeliver(CHAT)
  expect(await queuedIds(current)).toEqual([compact, followUp, agentCard])
  expect(delivered(current, 'agent follow-up')).toBe(0)
  // A lost reply replays the stored receipt, hold included.
  expect(
    receiptOf(
      await send('0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e', 'agent follow-up', { replayOnly: true })
    )
  ).toEqual(receipt)

  expect(await current.resume()).toMatchObject({ ok: true, value: { resumed: true } })
  await eventually(async () => expect(await queuedIds(current)).toEqual([followUp, agentCard]))
  await endTurnOf(current, compact, 'compact-turn')
  await eventually(async () => expect(await queuedIds(current)).toEqual([agentCard]))
  expect(delivered(current, 'agent follow-up')).toBe(0)
  await endTurnOf(current, followUp, 'follow-up-turn')
  await eventually(async () => expect(await queuedIds(current)).toEqual([]))
  await eventually(() => expect(delivered(current, 'agent follow-up')).toBe(1))
})

it('an agent-sent /compact waits behind the held cards too', async () => {
  const { current, send } = await start()
  const { compact, followUp } = await heldAfterFailure(current)

  const receipt = receiptOf(await send('1e7a4a1f-7c1e-4c9f-8e5d-4a3b2c1d0e9f', '/compact'))
  expect(receipt).toMatchObject({ delivery: 'admitted_queued', heldBy: 'failed_turn' })
  expect(await queuedIds(current)).toEqual([compact, followUp, receipt.chat.operationId])
})

it('--now still goes ahead of the held cards', async () => {
  const { current, send } = await start()
  const { compact, followUp } = await heldAfterFailure(current)

  const now = receiptOf(
    await send('2f8b5b20-8d2f-4da0-9f6e-5b4c3d2e1fa0', 'steer now', { now: true })
  )
  expect(now.delivery).toBe('admitted_submitted')
  expect(now.heldBy).toBeUndefined()
  await eventually(() => expect(delivered(current, 'steer now')).toBe(1))
  expect(await queuedIds(current)).toEqual([compact, followUp])
})

it.each(['success', 'failure'] as const)(
  'a message typed in the chat goes first; its %s decides whether the held cards follow',
  async (outcome) => {
    const { current, send } = await start()
    const { compact, followUp } = await heldAfterFailure(current)
    const held = receiptOf(await send('4b0d7d42-af41-4fc2-9b80-7d6e5f4a3b12', 'agent follow-up'))
    const agentCard = held.chat.operationId

    const typed = current.send('typed in the chat', 'queue-if-active')
    const fresh = await typed.result
    expect(fresh.ok && 'submission' in fresh.value).toBe(true)
    await eventually(() => expect(delivered(current, 'typed in the chat')).toBe(1))
    await current.settleAccepted(typed.id, 'typed-turn')
    await writeTurn(current, typed.id, 'typed-turn', 'running')
    // Behind a running turn the send queues as before, with no hold to report.
    const busy = receiptOf(await send('5c1e8e53-b052-4ad3-8c91-8e7f6a5b4c23', 'agent while busy'))
    expect(busy).toMatchObject({ delivery: 'admitted_queued' })
    expect(busy.heldBy).toBeUndefined()
    const busyCard = busy.chat.operationId
    expect(await queuedIds(current)).toEqual([compact, followUp, agentCard, busyCard])

    await writeTurn(current, typed.id, 'typed-turn', 'completed', outcome)
    if (outcome === 'failure') {
      await current.host.wakeQueuedMessages.andDeliver(CHAT)
      expect(await current.queuePause()).toEqual({ reason: 'failed' })
      expect(await queuedIds(current)).toEqual([compact, followUp, agentCard, busyCard])
      return
    }
    await eventually(async () =>
      expect(await queuedIds(current)).toEqual([followUp, agentCard, busyCard])
    )
    await endTurnOf(current, compact, 'compact-turn')
    await eventually(async () => expect(await queuedIds(current)).toEqual([agentCard, busyCard]))
    expect(delivered(current, 'agent follow-up')).toBe(0)
    await endTurnOf(current, followUp, 'follow-up-turn')
    await eventually(async () => expect(await queuedIds(current)).toEqual([busyCard]))
    await eventually(() => expect(delivered(current, 'agent follow-up')).toBe(1))
  }
)

it('still waits behind the held cards after Orca restarts', async () => {
  const { current, send, restart } = await start()
  const { compact, followUp } = await heldAfterFailure(current)
  await restart()

  const receipt = receiptOf(await send('6d2f9f64-c163-4be4-9da2-9f8a7b6c5d34', 'agent follow-up'))
  expect(receipt).toMatchObject({ delivery: 'admitted_queued', heldBy: 'failed_turn' })
  await current.host.wakeQueuedMessages.andDeliver(CHAT)
  expect(await queuedIds(current)).toEqual([compact, followUp, receipt.chat.operationId])
  expect(delivered(current, 'agent follow-up')).toBe(0)
})

it.each([
  { name: 'behind a running turn', setup: 'busy', delivery: 'admitted_queued' },
  { name: 'to an idle chat', setup: 'idle', delivery: 'admitted_submitted' },
  {
    name: 'after a failed turn with nothing held',
    setup: 'failed-empty',
    delivery: 'admitted_submitted'
  }
] as const)('sends $name as before', async ({ setup, delivery }) => {
  const { current, send } = await start()
  if (setup !== 'idle') {
    const person = await liveTurn(current, 'person-turn')
    if (setup === 'failed-empty') {
      await writeTurn(current, person, 'person-turn', 'completed', 'failure')
    }
  }

  const receipt = receiptOf(await send('3a9c6c31-9e30-4eb1-8a7f-6c5d4e3f2a01', 'agent message'))
  expect(receipt.delivery).toBe(delivery)
  expect(receipt.heldBy).toBeUndefined()
  if (delivery === 'admitted_submitted') {
    await eventually(() => expect(delivered(current, 'agent message')).toBe(1))
  }
})
