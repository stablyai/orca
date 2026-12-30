import { AGENT_SESSION_INITIAL_HISTORY_LIMIT } from '#shared/agent-session/agent-session-history-limits'
import type { AgentSessionHistoryPage } from '#shared/agent-session/agent-session-wire'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { callAgentSession } from './mobile-structured-agent-session-rpc'
import { cachedHostSubscribeCapabilities } from './mobile-structured-subscribe-capabilities'

// The chat waits for this page before it subscribes, so a late one must give way.
const NAMED_CHAT_READ_LIMIT_MS = 3_000
// If another tab opened instead, opening this chat much later must not draw it as it was.
const NAMED_CHAT_PAGE_KEEP_MS = 10_000

type NamedChatPage = {
  page: Promise<AgentSessionHistoryPage | null>
  /** Asked with every agent's rows; without it the page may lack subagents'. */
  allAgentRows: boolean
}

let asked: ({ client: RpcClient; sessionId: string } & NamedChatPage) | null = null

/** Reads the chat a tap named while its session's tabs are still on their way. Returns how to drop it. */
export function readNamedChat(client: RpcClient, sessionId: string): () => void {
  // The page's bridge times out only requests that carry a signal.
  const read = new AbortController()
  const allAgentRows = cachedHostSubscribeCapabilities(client)?.subagentRows === true
  const page = callAgentSession(
    client,
    'agentSession.history',
    {
      sessionId,
      direction: 'tail',
      limit: AGENT_SESSION_INITIAL_HISTORY_LIMIT,
      ...(allAgentRows ? { subagentRows: 1 as const } : {})
    },
    NAMED_CHAT_READ_LIMIT_MS,
    { signal: read.signal }
  ).then(
    (result) => (result.ok ? result.page : null),
    () => null
  )
  const ask = { client, sessionId, page, allAgentRows }
  asked = ask
  const drop = () => {
    clearTimeout(expiry)
    read.abort()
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
  const { page, allAgentRows } = asked
  asked = null
  return { page, allAgentRows }
}
