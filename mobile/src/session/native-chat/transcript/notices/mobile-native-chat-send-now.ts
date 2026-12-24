import { createContext } from 'react'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'

/** Delivers a message the agent holds for its running step; absent without a host connection. */
export const MobileNativeChatSendNowContext = createContext<
  ((clientMessageId: string) => Promise<unknown>) | undefined
>(undefined)

export function mobileNativeChatSendNow(
  client: RpcClient | null | undefined,
  sessionId: string | null
): ((clientMessageId: string) => Promise<unknown>) | undefined {
  if (!client || !sessionId) {
    return undefined
  }
  // A refusal needs no notice: the row keeps waiting, and is read after the step either way.
  return (clientMessageId) =>
    client
      .sendRequest('agentSession.sendNow', { sessionId, clientMessageId })
      .catch(() => undefined)
}
