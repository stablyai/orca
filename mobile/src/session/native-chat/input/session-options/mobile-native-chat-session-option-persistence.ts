import { translate } from '../../../../i18n/mobile-i18n'
import { isMobileMethodUnavailableError } from '../../../../transport/rpc/mobile-method-unavailable'
import { isRpcDeliveryUnknown } from '../../../../transport/rpc/rpc-delivery-ambiguity'
import { beginSessionPickSave } from '#shared/native-chat/input/session-options/unanswered-session-pick-saves'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { NativeChatSessionOptionSettingsMutation } from '#shared/native-chat/input/native-chat-session-options'
import type { StructuredSessionOptionPick } from '#shared/agent-session/options/structured-agent-session-options'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { nativeChatSessionOptionsWrite } from './mobile-native-chat-options-operations'

// Forward session-scoped picks to the owning host so bot chats keep their model without altering global defaults.
function writeMobileNativeChatSessionOptions(
  client: RpcClient,
  mutation: NativeChatSessionOptionSettingsMutation,
  onFailed: (message: string) => void
): Promise<void> {
  if (mutation.type !== 'apply-picks' || !mutation.sessionId?.trim()) {
    return Promise.resolve()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog names the five TUI agents and the two settable option shapes; the composer's own types are wider, and narrowing either here would change the bytes main put on the wire.
  const params = mutation as Parameters<typeof nativeChatSessionOptionsWrite.request>[1]
  const answered = beginSessionPickSave(client, mutation)
  return nativeChatSessionOptionsWrite
    .request(client, params)
    .then((reply) => {
      // A host that can't keep this pick, such as an older one, has no failed save to report.
      if (
        !reply.ok &&
        reply.error.code !== 'invalid_argument' &&
        !isMobileMethodUnavailableError(reply.error.code, reply.error.message)
      ) {
        throw new Error(reply.error.message)
      }
      answered(reply.ok)
    })
    .catch((error: unknown) => {
      if (answered(false)) {
        return
      }
      onFailed(
        isRpcDeliveryUnknown(error)
          ? translate(
              'app.mobileOnboarding.saveChoiceUnconfirmed',
              'Orca couldn’t confirm that your choice was saved.'
            )
          : translate(
              'app.mobileOnboarding.saveChoiceFailed',
              'Your choice could not be saved. Try again.'
            )
      )
    })
}

export function persistMobileStructuredOptionPicks(args: {
  client: RpcClient | null
  agent: AgentType
  picks: readonly StructuredSessionOptionPick[]
  sessionId?: string | null
  onFailed: (message: string) => void
}): Promise<void> {
  const { agent, client, picks, sessionId, onFailed } = args
  if (!client || picks.length === 0) {
    return Promise.resolve()
  }
  const normalizedSessionId = sessionId?.trim() || undefined
  return writeMobileNativeChatSessionOptions(
    client,
    {
      type: 'apply-picks',
      agent,
      picks: [...picks],
      ...(normalizedSessionId ? { sessionId: normalizedSessionId } : {})
    },
    onFailed
  )
}
