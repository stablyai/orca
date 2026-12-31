import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { isRefusedByHost } from '#shared/older-versions/hosts-before'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import {
  AGENT_SESSION_EXPLICIT_CODEX_SPEED_CAPABILITY,
  codexSpeedPick,
  type NativeChatSessionOptionSettingsMutation
} from '#shared/native-chat/input/native-chat-session-options'
import { chosenModelOptionPicks } from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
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

/** Forward session-scoped picks to the owning runtime for bot ownership and chat defaults. */
export function enqueueSessionOptionSettingsWrite(
  target: RuntimeClientTarget,
  mutation: NativeChatSessionOptionSettingsMutation,
  options: {
    expectedEnvironmentPairingRevision?: number
    implicitSpeed?: boolean
    fastServiceTier?: string
  } = {}
): Promise<void> {
  const { implicitSpeed, fastServiceTier, expectedEnvironmentPairingRevision } = options
  if (mutation.type !== 'apply-picks' || !mutation.sessionId) {
    return Promise.resolve()
  }
  return callRuntimeRpc(target, 'settings.mutateNativeChatSessionOptions', mutation, {
    expectedEnvironmentPairingRevision,
    paramsForStatus:
      !implicitSpeed && codexSpeedPick(mutation)
        ? (status) =>
            target.kind === 'local' ||
            status?.capabilities?.includes(AGENT_SESSION_EXPLICIT_CODEX_SPEED_CAPABILITY)
              ? { ...mutation, explicitSpeed: true, ...(fastServiceTier && { fastServiceTier }) }
              : mutation
        : undefined
  })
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
