import { createContext, useMemo } from 'react'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

/** What a chat gives its MCP App view cards: its host, its session and where its composer's draft is kept. */
export type MobileNativeChatMcpAppViewSource = {
  client: RpcClient
  sessionId: string
  draftKey: string | null
}

// Null where a transcript has no structured chat behind it: no cards are drawn there.
export const MobileNativeChatMcpAppViewSourceContext =
  createContext<MobileNativeChatMcpAppViewSource | null>(null)

/** One identity while the chat's client, session and draft stay. */
export function useMobileNativeChatMcpAppViewSource(
  chat: { client: RpcClient; sessionId: string } | null,
  draftKey: string | null
): MobileNativeChatMcpAppViewSource | null {
  const client = chat?.client ?? null
  const sessionId = chat?.sessionId ?? null
  return useMemo(
    () => (client && sessionId ? { client, sessionId, draftKey } : null),
    [client, draftKey, sessionId]
  )
}
