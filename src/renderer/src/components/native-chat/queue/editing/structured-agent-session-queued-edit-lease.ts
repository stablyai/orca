import type { AgentSessionQueuedMessageEditHoldResult } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  startQueuedEditLease as startSharedQueuedEditLease,
  type QueuedEditLeaseLoss
} from '../../../../../../shared/native-chat/input/queued-messages/queued-message-edit-lease'

export function startQueuedEditLease(input: {
  target: RuntimeClientTarget
  sessionId: string
  messageId: string
  editId: string
  expectedBodyFingerprint: string
  onLost: (loss: QueuedEditLeaseLoss) => void
}) {
  return startSharedQueuedEditLease({
    sessionId: input.sessionId,
    messageId: input.messageId,
    editId: input.editId,
    expectedBodyFingerprint: input.expectedBodyFingerprint,
    onLost: input.onLost,
    request: (params) =>
      callStructuredAgentSession<AgentSessionQueuedMessageEditHoldResult>(
        input.target,
        'agentSession.queuedMessageEditHold',
        params
      )
  })
}
