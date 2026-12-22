import { ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RpcResponse } from '../rpc/core'
import type {
  AgentSendReceipt,
  AgentSendResult,
  AgentWaitResult
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import type { AgentJournalTurnLifecycleState } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnOutcome } from '../../../shared/agent-status/lifecycle/agent-turn-outcome'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { expect } from 'vitest'
import type { StructuredSendObservationHost } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-send-observation'
import { readTestHostJournal } from '../../native-chat/agent-session-journal/journal-observation.test-support'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

export const CHAT = testOrcaSessionId('6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f')

/** Writes the provider's record of one turn, as its lifecycle stream does. */
export async function writeTurn(
  current: QueuedMessageTestRig,
  clientMessageId: string,
  turnId: string,
  state: AgentJournalTurnLifecycleState,
  outcome?: AgentJournalTurnOutcome
): Promise<void> {
  current.providerEvents().appendLifecycleBatch!(
    `${turnId}:${state}:${outcome ?? 'none'}`,
    [
      {
        kind: 'item',
        identity: { provider: 'codex', threadId: HOST_TEST_THREAD, turnId, ordinal: 0 },
        body: {
          kind: 'turn',
          turnId,
          userItemId: agentJournalSubmissionKey(clientMessageId),
          state,
          startedAt: HOST_TEST_NOW,
          ...(state === 'running' ? {} : { completedAt: HOST_TEST_NOW + 1 }),
          ...(outcome ? { outcome } : {})
        },
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    ],
    { lifecycle: true }
  )
  await current.host.flushStreamedEvents(CHAT)
}

/** A person's turn the chat is running, so the next sends queue behind it. */
export async function liveTurn(current: QueuedMessageTestRig, turnId: string): Promise<string> {
  const id = await current.workingSend()
  await current.settleAccepted(id, turnId)
  await writeTurn(current, id, turnId, 'running')
  return id
}

/** The submission the chat handed the card over as, once it has. */
export async function handoffOf(current: QueuedMessageTestRig, draftId: string): Promise<string> {
  let id = ''
  await eventually(async () => {
    id = await current.handoffId(draftId)
  })
  return id
}

/** Every input the chat holds for one operation: its submissions, handoffs and card. */
export async function inputsFor(
  current: QueuedMessageTestRig,
  operationId: string
): Promise<number> {
  const journal = await readTestHostJournal(current.host, CHAT)
  const cards = await current.drafts()
  return (
    journal.submissions.filter(
      (entry) => entry.clientMessageId === operationId || entry.queuedMessageId === operationId
    ).length + cards.filter((card) => card.messageId === operationId).length
  )
}

export function appendReply(current: QueuedMessageTestRig, turnId: string, text: string) {
  const turn = { provider: 'codex' as const, threadId: HOST_TEST_THREAD, turnId, ordinal: 0 }
  current
    .providerEvents()
    .appendItem(
      { ...turn, ordinal: 1 },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
      { turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) } }
    )
}

export async function finishReply(
  current: QueuedMessageTestRig,
  operationId: string,
  turnId: string,
  text: string
) {
  await eventually(async () =>
    expect((await current.submission(operationId))?.handedOverAt).toBeDefined()
  )
  await current.settleAccepted(operationId, turnId)
  await writeTurn(current, operationId, turnId, 'running')
  appendReply(current, turnId, text)
  await writeTurn(current, operationId, turnId, 'completed', 'success')
}

export async function clearChat(current: QueuedMessageTestRig) {
  const clear = { command: 'clear' } as const
  const envelope = current.envelope(
    clear,
    'agentSession.conversationCommand',
    hostTestOperationId()
  )
  const expectedRuntimeFence = current.store.getRecord(CHAT)!.lease.runtimeFence
  expect(
    await current.host.conversationCommand(QUEUED_RIG_CALLER, {
      ...clear,
      envelope: { ...envelope, expectedRuntimeFence }
    })
  ).toMatchObject({ ok: true })
}

/** Inject one failure or change between the evidence read and reply publication. */
export function replyReadFault(
  current: QueuedMessageTestRig,
  fault: 'oversized' | 'rewound' | 'advanced' | 'expired',
  controller: AbortController
): StructuredSendObservationHost {
  return {
    currentWork: (...args) => current.host.currentWork(...args),
    journalReads: async (id) => {
      const reads = await current.host.journalReads(id)
      return {
        ...reads,
        operationWindow: (anchors, options) => {
          if (fault === 'oversized' && !anchors.sendTurnEvidence) {
            throw new Error('journal window exceeded the read budget')
          }
          return reads.operationWindow(anchors, options)
        },
        cursor: async () => {
          const cursor = await reads.cursor()
          if (fault === 'expired') {
            controller.abort()
            controller.signal.throwIfAborted()
          }
          if (fault === 'advanced') {
            return { ...cursor, sequence: cursor.sequence + 1 }
          }
          return fault === 'rewound' ? { ...cursor, epoch: 'after-rewind' } : cursor
        }
      }
    }
  }
}

export function resultOf<T>(response: RpcResponse): T {
  if (!response.ok) {
    throw new Error(`${response.error.code}: ${response.error.message}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each call names the method whose result type it reads
  return response.result as T
}

export function receiptOf(response: RpcResponse): AgentSendReceipt {
  const result = resultOf<AgentSendResult>(response)
  if (result.status !== 'accepted') {
    throw new Error(`send refused: ${result.message}`)
  }
  return result.receipt
}

export const REQUEST_A = '0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e'
export const REQUEST_B = '1e7a4a1f-7c1e-4c9f-8e5d-4a3b2c1d0e9f'
export const REQUEST_C = '2f8b5b20-8d2f-4da0-9f6e-5b4c3d2e1fa0'

export function sendAndWait(
  dispatch: (
    method: string,
    params: unknown,
    extra?: Record<string, unknown>
  ) => Promise<RpcResponse>,
  address: string
) {
  const send = (requestId: string, text: string, options: { now?: true; replayOnly?: true } = {}) =>
    dispatch(
      'agent.send',
      { id: address, text, ...(options.now ? { now: true } : {}) },
      {
        orchestrationRequestId: requestId,
        ...(options.replayOnly
          ? { orchestrationContractVersion: ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION }
          : {})
      }
    )
  const agentWait = async (requestId: string, timeoutMs = 500): Promise<AgentWaitResult> =>
    resultOf<AgentWaitResult>(await dispatch('agent.wait', { requestId, timeoutMs }))
  const agentReply = async (requestId: string) =>
    resultOf<AgentWaitResult>(
      await dispatch('agent.wait', { requestId, reply: true, timeoutMs: 500 })
    )
  return { send, agentWait, agentReply }
}
