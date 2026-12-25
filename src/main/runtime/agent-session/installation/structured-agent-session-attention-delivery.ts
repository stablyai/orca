import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionRuntimeDeps } from './structured-agent-session-runtime-contract'

export function subscribeHostAttentionDelivery(
  host: StructuredAgentSessionHost,
  delivery: StructuredAgentSessionRuntimeDeps['attentionDelivery']
): void {
  if (!delivery) {
    return
  }
  host.subscribeTurnCompletions({
    id: 'host-attention-delivery',
    userNotifications: true,
    includePrompts: true,
    emit: (event) => {
      if (event.type === 'end') {
        return
      }
      const sessionId =
        event.type === 'prompt' ? event.prompt.sessionId : event.completion.sessionId
      delivery.deliver(event, host.readStatusSummary(sessionId))
    },
    onState: delivery.reconcile,
    onClosed: delivery.forget
  })
}
