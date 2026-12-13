import type { NativeChatSessionOptionSettingsMutation } from '../../../../../../shared/native-chat/input/native-chat-session-options'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** Forward session-scoped picks to the owning runtime so bot chats keep their model without altering global defaults. */
export function enqueueSessionOptionSettingsWrite(
  target: RuntimeClientTarget,
  mutation: NativeChatSessionOptionSettingsMutation,
  options: { expectedEnvironmentPairingRevision?: number } = {}
): Promise<void> {
  if (mutation.type !== 'apply-picks' || !mutation.sessionId) {
    return Promise.resolve()
  }
  return callRuntimeRpc(target, 'settings.mutateNativeChatSessionOptions', mutation, options)
    .then(() => undefined)
    .catch(() => undefined)
}
