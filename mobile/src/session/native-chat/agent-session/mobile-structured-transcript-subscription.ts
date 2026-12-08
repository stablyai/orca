import type { AgentSessionSubscribeEvent } from '../../../../../src/shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionLiveSubscribe } from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-live-read'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { callAgentSession } from './mobile-structured-agent-session-rpc'

function isSubscribeEvent(value: unknown): value is AgentSessionSubscribeEvent {
  if (typeof value !== 'object' || value === null || !('type' in value)) {
    return false
  }
  const type = value.type
  return type === 'snapshot' || type === 'batch' || type === 'reset' || type === 'end'
}

// Subscribe after the hold settles even on refusal: older hosts can start on the next send, so their transcript must remain visible.
export function subscribeTranscriptAfterHold(
  client: RpcClient,
  held: Promise<unknown>,
  isEnded: () => boolean,
  onOpen?: (params: Parameters<StructuredAgentSessionLiveSubscribe>[0]) => void
): StructuredAgentSessionLiveSubscribe {
  return async (params, onEvent, onError) => {
    onOpen?.(params)
    await held.catch(() => undefined)
    if (isEnded()) {
      return { unsubscribe: () => {} }
    }
    const close = client.subscribe('agentSession.subscribe', params, (raw) => {
      if (typeof raw === 'object' && raw !== null && 'type' in raw && raw.type === 'error') {
        // A stream's error frame carries the host's error, refusal and all, under `error`.
        onError('error' in raw && raw.error !== undefined ? raw.error : raw)
        return
      }
      if (isSubscribeEvent(raw)) {
        onEvent(raw)
      }
    })
    return { unsubscribe: close }
  }
}

export function releaseHeldAgentSession(
  client: RpcClient,
  held: Promise<unknown>,
  sessionId: string,
  holderId: string
): void {
  void held
    .then(() =>
      callAgentSession(client, 'agentSession.release', { sessionId, holderId }, undefined, {
        failWhenDisconnected: true
      }).catch(() => undefined)
    )
    .catch(() => undefined)
}
