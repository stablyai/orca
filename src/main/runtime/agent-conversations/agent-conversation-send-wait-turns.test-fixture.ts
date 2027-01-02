import type { AgentJournalTurnLifecycleState } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnOutcome } from '../../../shared/agent-status/lifecycle/agent-turn-outcome'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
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

/** Sends the chat's in-place `/clear`. */
export function clearChat(current: QueuedMessageTestRig) {
  const fields = { command: 'clear' as const }
  return current.host.conversationCommand(QUEUED_RIG_CALLER, {
    ...fields,
    envelope: current.envelope(fields, 'agentSession.conversationCommand', hostTestOperationId())
  })
}

/** Rewinds the chat to before one of its messages and returns its refusal, if any. */
export async function rewindRefusalMessage(
  current: QueuedMessageTestRig,
  clientMessageId: string,
  expectedEpoch: string
): Promise<string | undefined> {
  const fields = { itemId: agentJournalSubmissionKey(clientMessageId), expectedEpoch }
  const result = await current.host.mutations.rewind(QUEUED_RIG_CALLER, {
    ...fields,
    envelope: current.envelope(fields, 'agentSession.rewind', hostTestOperationId())
  })
  return result.ok ? undefined : result.refusal.message
}
