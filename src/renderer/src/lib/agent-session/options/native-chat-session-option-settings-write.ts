import {
  AGENT_SESSION_EXPLICIT_CODEX_SPEED_CAPABILITY,
  includesCodexSpeedPick,
  type NativeChatSessionOptionSettingsMutation
} from '#shared/native-chat/input/native-chat-session-options'
import { chosenModelOptionPicks } from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** Remember a model chosen with its agent, so the next new chat starts on it. */
export function rememberChosenModel(
  target: RuntimeClientTarget,
  agent: string,
  options: Readonly<Record<string, string>> | undefined,
  sessionId: string
): void {
  const picks = chosenModelOptionPicks(options)
  if (picks.length) {
    void enqueueSessionOptionSettingsWrite(target, { type: 'apply-picks', agent, picks, sessionId })
  }
}

/** Forward session-scoped picks to the owning runtime for bot ownership and chat defaults. */
export function enqueueSessionOptionSettingsWrite(
  target: RuntimeClientTarget,
  mutation: NativeChatSessionOptionSettingsMutation,
  {
    implicitSpeed,
    ...options
  }: { expectedEnvironmentPairingRevision?: number; implicitSpeed?: boolean } = {}
): Promise<void> {
  if (mutation.type !== 'apply-picks' || !mutation.sessionId) {
    return Promise.resolve()
  }
  return callRuntimeRpc(target, 'settings.mutateNativeChatSessionOptions', mutation, {
    ...options,
    paramsForStatus:
      !implicitSpeed && includesCodexSpeedPick(mutation)
        ? (status) =>
            target.kind === 'local' ||
            status?.capabilities?.includes(AGENT_SESSION_EXPLICIT_CODEX_SPEED_CAPABILITY)
              ? { ...mutation, explicitSpeed: true }
              : mutation
        : undefined
  })
    .then(() => undefined)
    .catch(() => undefined)
}
