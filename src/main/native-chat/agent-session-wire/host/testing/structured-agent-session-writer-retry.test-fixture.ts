import type { QueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'

/** Capture the published card before any concurrent edit. Reuse these fields for replay. */
export async function retryRequest(
  current: QueuedMessageTestRig,
  messageId: string,
  operationId = hostTestOperationId()
) {
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  const visible = page.ok && page.page.queuedMessages?.find((card) => card.messageId === messageId)
  if (!visible || !visible.retryRevision) {
    throw new Error('Expected a published writer retry revision')
  }
  const fields = { messageId, expectedRetryRevision: visible.retryRevision }
  return {
    ...fields,
    envelope: current.envelope(fields, 'agentSession.queuedMessageSend', operationId)
  }
}
