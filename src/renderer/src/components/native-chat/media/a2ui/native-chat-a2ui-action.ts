// The action seam: a surface action becomes one JSON line on the composer send path.
import type { ActionPayload } from '@a2ui/web_core/v1_0'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

// web_core's own toOutboundActionMessage builds the same shape for >=1.0; this one keeps every key the action carries.
export function serializeA2uiActionPayload(payload: ActionPayload): string {
  return JSON.stringify({ version: '1.0', action: payload })
}

export function createA2uiActionSender(options: {
  sessionId: string
  target: RuntimeClientTarget
  sender: (input: {
    sessionId: string
    target: RuntimeClientTarget
    text: string
    delivery: 'queue-if-active'
  }) => unknown
}): (payload: ActionPayload) => void {
  const { sessionId, target, sender } = options
  return (payload) =>
    sender({
      sessionId,
      target,
      text: serializeA2uiActionPayload(payload),
      delivery: 'queue-if-active'
    })
}
