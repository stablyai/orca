import type { AgentJournalTurnLifecycleState } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnOutcome } from '../../../shared/agent-status/lifecycle/agent-turn-outcome'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { expect } from 'vitest'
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
