import type { AgentType } from '../../../../../../src/shared/agent-status/contracts/agent-status-types'
import type { NativeChatSessionOptionSettingsMutation } from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import type { StructuredSessionOptionPick } from '../../../../../../src/shared/agent-session/options/structured-agent-session-options'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { nativeChatSessionOptionsWrite } from './mobile-native-chat-options-operations'

// Persist on the host that seeds future sessions; best-effort failure only loses that next-session default.
export function writeMobileNativeChatSessionOptions(
  client: RpcClient,
  mutation: NativeChatSessionOptionSettingsMutation
): Promise<void> {
  const write = (next: NativeChatSessionOptionSettingsMutation) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog names the five TUI agents and the two settable option shapes; the composer's own types are wider, and narrowing either here would change the bytes main put on the wire.
    const params = next as Parameters<typeof nativeChatSessionOptionsWrite.request>[1]
    return nativeChatSessionOptionsWrite.request(client, params)
  }
  return write(mutation)
    .then((response) => {
      // COMPAT: a host from before picks named their chat refuses the field; it keeps them as chat picks.
      if (
        mutation.type === 'apply-picks' &&
        mutation.sessionId !== undefined &&
        !response.ok &&
        response.error.code === 'invalid_argument'
      ) {
        const { sessionId: _sessionId, ...withoutSession } = mutation
        return write(withoutSession)
      }
      return response
    })
    .then(() => undefined)
    .catch(() => undefined)
}

export function persistMobileStructuredOptionPicks(args: {
  client: RpcClient | null
  agent: AgentType
  picks: readonly StructuredSessionOptionPick[]
  sessionId?: string | null
}): Promise<void> {
  const { agent, client, picks, sessionId } = args
  if (!client || picks.length === 0) {
    return Promise.resolve()
  }
  const normalizedSessionId = sessionId?.trim() || undefined
  return writeMobileNativeChatSessionOptions(client, {
    type: 'apply-picks',
    agent,
    picks: [...picks],
    ...(normalizedSessionId ? { sessionId: normalizedSessionId } : {})
  })
}
