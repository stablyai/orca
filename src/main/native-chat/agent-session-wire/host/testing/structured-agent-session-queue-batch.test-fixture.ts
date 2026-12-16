import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentSessionQueueBatch } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { QueuedMessagesSendAllParams } from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'

export async function openBatchTurn(
  current: QueuedMessageTestRig,
  turnId = 'running-turn',
  owed = false
) {
  const opening = await current.workingSend()
  if (!owed) {
    await current.settleAccepted(opening, 'opening')
  }
  const identity = { provider: 'codex' as const, threadId: THREAD, turnId, ordinal: 0 }
  const turn = {
    kind: 'turn' as const,
    turnId,
    userItemId: agentJournalSubmissionKey(opening),
    startedAt: HOST_TEST_NOW
  }
  const placement = { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  await current.journal().appendItem(identity, { ...turn, state: 'running' }, placement)
  return (outcome: 'success' | 'failure' = 'failure') =>
    current
      .journal()
      .appendItem(
        identity,
        { ...turn, state: 'completed', completedAt: HOST_TEST_NOW + 1, outcome },
        placement
      )
}

export function batchRequest(
  current: QueuedMessageTestRig,
  batch: AgentSessionQueueBatch,
  id = hostTestOperationId()
) {
  const envelope = {
    ...current.envelope({ batch }, 'agentSession.queuedMessagesSendAll', id),
    expectedRuntimeFence: current.store.getConversation(SESSION)!.currentFence
  }
  const params = QueuedMessagesSendAllParams.parse({ envelope, batch })
  return () => current.host.queuedMessagesSendAll(QUEUED_RIG_CALLER, params)
}
