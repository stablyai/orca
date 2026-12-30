import { AGENT_SESSION_INITIAL_HISTORY_LIMIT } from '../../../../../src/shared/agent-session/agent-session-history-limits'
import type { AgentSessionHistoryPage } from '../../../../../src/shared/agent-session/agent-session-wire'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { callAgentSession } from './mobile-structured-agent-session-rpc'

// The chat waits for this page before it subscribes, so a late one must give way. The page's bridge
// times out no request by itself.
const NAMED_CHAT_READ_LIMIT_MS = 3_000
// If another tab opened instead, opening this chat much later must not draw it as it was.
const NAMED_CHAT_PAGE_KEEP_MS = 10_000

type NamedChatPage = Promise<AgentSessionHistoryPage | null>

let asked: { client: RpcClient; sessionId: string; page: NamedChatPage } | null = null

/** Reads the chat a tap named while its session's tabs are still on their way. Returns how to drop it. */
export function readNamedChat(client: RpcClient, sessionId: string): () => void {
  let limit: ReturnType<typeof setTimeout> | undefined
  const page = Promise.race([
    callAgentSession(client, 'agentSession.history', {
      sessionId,
      direction: 'tail',
      limit: AGENT_SESSION_INITIAL_HISTORY_LIMIT
    }).then(
      (result) => (result.ok ? result.page : null),
      () => null
    ),
    new Promise<null>((resolve) => {
      limit = setTimeout(() => resolve(null), NAMED_CHAT_READ_LIMIT_MS)
    })
  ]).finally(() => clearTimeout(limit))
  const ask = { client, sessionId, page }
  asked = ask
  const drop = () => {
    clearTimeout(expiry)
    if (asked === ask) {
      asked = null
    }
  }
  const expiry = setTimeout(drop, NAMED_CHAT_PAGE_KEEP_MS)
  return drop
}

/** The page read ahead for this chat, once: later opens read live. */
export function takeNamedChatPage(client: RpcClient, sessionId: string): NamedChatPage | null {
  if (asked?.client !== client || asked.sessionId !== sessionId) {
    return null
  }
  const { page } = asked
  asked = null
  return page
}
