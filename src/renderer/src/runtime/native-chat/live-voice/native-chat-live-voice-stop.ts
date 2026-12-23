import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'

export function stopVoiceOnHost(
  target: RuntimeClientTarget,
  params: { sessionId: string; callId: string },
  reason: string
): void {
  const send = (fields: { reason?: string }) =>
    callRuntimeRpc(
      target,
      'agentSession.voiceConversation',
      { ...params, action: 'stop', ...fields },
      { background: true, wake: false }
    )
  // An older host refuses the reason.
  void send({ reason })
    .catch(() => send({}))
    .catch(() => {})
}
