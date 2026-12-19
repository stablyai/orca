import type { McpAppToolResult } from '../../../../../src/shared/native-chat/mcp-apps/native-chat-mcp-app'
import { createContext, useMemo } from 'react'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

export type MobileNativeChatMcpAppViewCall =
  | { ok: true; result: McpAppToolResult; receipt?: string }
  | {
      ok: false
      code: 'desktop-required' | 'unknown' | 'failed'
      receipt?: string
      previousTool?: string
      notDispatched?: boolean
      message?: string
    }

/** What a chat gives its MCP App view cards: its host, its session and where its composer's draft is kept. */
export type MobileNativeChatMcpAppViewSource = {
  client: RpcClient
  clientKey: number
  sessionId: string
  draftKey: string | null
  legacyRow?: string
}

// Cancellation gates dispatch. Once sent, keep waiting for a receipt even if the app stops listening.
export function mcpAppRequestOptions(timeoutMs: number, signal?: AbortSignal) {
  return {
    timeoutMs,
    budgetSpansConnect: true,
    ...(signal && { beforeSend: () => signal.throwIfAborted() })
  }
}

export function mobileMcpAppRow(
  source: MobileNativeChatMcpAppViewSource,
  itemId: string,
  viewId?: string
) {
  return {
    sessionId: source.sessionId,
    itemId,
    ...(viewId ? { viewId } : { legacyRow: source.legacyRow })
  }
}

const clientKeys = new WeakMap<RpcClient, number>()
let nextKey = 0
function clientKey(client: RpcClient): number {
  const key = clientKeys.get(client) ?? ++nextKey
  clientKeys.set(client, key)
  return key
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
    () =>
      client && sessionId ? { client, clientKey: clientKey(client), sessionId, draftKey } : null,
    [client, draftKey, sessionId]
  )
}
