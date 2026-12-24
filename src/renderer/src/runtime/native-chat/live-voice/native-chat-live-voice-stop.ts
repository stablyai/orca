import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'

// A host that never heard a stop still holds that call and refuses the next one.
const unconfirmed = new Map<string, () => Promise<void>>()

export function stopVoiceOnHost(
  target: RuntimeClientTarget,
  params: { sessionId: string; callId: string },
  reason: string
): void {
  const key = JSON.stringify(target)
  const send = (fields: { reason?: string }) =>
    callRuntimeRpc(
      target,
      'agentSession.voiceConversation',
      { ...params, action: 'stop', ...fields },
      { background: true, wake: false, timeoutMs: 5_000 }
    )
  const attempt = (): Promise<void> =>
    // An older host refuses the reason.
    send({ reason })
      .catch(() => send({}))
      .then(
        () => {
          if (unconfirmed.get(key) === attempt) {
            unconfirmed.delete(key)
          }
        },
        () => {}
      )
  unconfirmed.set(key, attempt)
  void attempt()
}

export function retryUnconfirmedVoiceStop(target: RuntimeClientTarget): Promise<void> | undefined {
  return unconfirmed.get(JSON.stringify(target))?.()
}
