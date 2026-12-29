import type { StructuredAgentSessionTargetSelection } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'

/** Stages a composer target pick on the session, as switching agent or model does. */
export function stageTarget(
  current: QueuedMessageTestRig,
  targetSelection: (StructuredAgentSessionTargetSelection & { confirmedHomeSwitch?: true }) | null
) {
  const caller = { ...QUEUED_RIG_CALLER, userClient: 'desktop' as const }
  return current.host.mutations.setTargetSelection(caller, {
    envelope: {
      ...current.envelope(
        { targetSelection },
        'agentSession.setTargetSelection',
        hostTestOperationId()
      ),
      expectedRuntimeFence: current.store.getConversation(SESSION)!.currentFence
    },
    typedBy: { by: 'host' },
    targetSelection
  })
}
