import type { CodexSwitchSpeed } from '#shared/native-chat/input/session-options/codex-chat-speed'
import {
  explicitCodexSpeedMutation,
  type CodexSpeedEdit,
  codexSpeedPick,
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
  sessionId: string,
  speed?: CodexSwitchSpeed
): void {
  const picks = chosenModelOptionPicks(options, speed)
  if (picks.length) {
    const mutation = { type: 'apply-picks', agent, picks, sessionId } as const
    void enqueueSessionOptionSettingsWrite(target, mutation, speed)
  }
}

/** Forward session-scoped picks to the owning runtime for bot ownership and chat defaults. */
export function enqueueSessionOptionSettingsWrite(
  target: RuntimeClientTarget,
  mutation: NativeChatSessionOptionSettingsMutation,
  options: CodexSpeedEdit & { expectedEnvironmentPairingRevision?: number } = {}
): Promise<void> {
  const { implicitSpeed, expectedEnvironmentPairingRevision } = options
  if (mutation.type !== 'apply-picks' || !mutation.sessionId) {
    return Promise.resolve()
  }
  return callRuntimeRpc(target, 'settings.mutateNativeChatSessionOptions', mutation, {
    expectedEnvironmentPairingRevision,
    paramsForStatus:
      !implicitSpeed && codexSpeedPick(mutation)
        ? (status) =>
            explicitCodexSpeedMutation(
              mutation,
              options,
              target.kind === 'local' ? 'local' : status?.capabilities
            )
        : undefined
  })
    .then(() => undefined)
    .catch(() => undefined)
}
