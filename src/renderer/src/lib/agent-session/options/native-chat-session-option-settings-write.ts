import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { isRefusedByHost } from '#shared/older-versions/hosts-before'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { NativeChatSessionOptionSettingsMutation } from '#shared/native-chat/input/native-chat-session-options'
import { chosenModelOptionPicks } from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import type { AgentLaunchChoice } from '@/lib/agent-session/launch/routing/agent-menu-selection'
import type { LaunchAgentInNewTabArgs } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-args'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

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

/** Remember what was picked for a chat before it opens, so a pick inside it is always the later write.
 *  An effort picked alone goes with `chatModel`, the model it was shown under. */
export function rememberNewChatPick(
  choice: Omit<AgentLaunchChoice, 'requestedSurface'> | undefined,
  picked: Pick<LaunchAgentInNewTabArgs, 'chatSessionOptions' | 'sessionOptions'> | undefined,
  chatModel: string | undefined
): void {
  const target =
    choice?.route === 'structured-native-chat' &&
    structuredAgentSessionTargetForHost(choice.executionHostId)
  if (target) {
    const options = picked?.chatSessionOptions ?? picked?.sessionOptions
    rememberChosenModel(
      target,
      choice.agent,
      options?.effort && chatModel ? { model: chatModel, ...options } : options,
      createNonSecureContextUuid()
    )
  }
}

/** Forward session-scoped picks to the owning runtime for bot ownership and chat defaults. */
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
    .catch((error: unknown) => {
      // A host that can't keep this pick, such as an older one, has no failed save to report.
      if (
        isRefusedByHost(error) ||
        hasRuntimeRpcErrorCode(error, 'forbidden') ||
        hasRuntimeRpcErrorCode(error, 'invalid_argument')
      ) {
        return
      }
      toast.error(
        translate(
          'settings.agents.saveFailed',
          'Couldn’t save agent settings. Check the host connection and try again.'
        ),
        { id: 'session-option-settings-write' }
      )
    })
}
