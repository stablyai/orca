export const AGENT_CHAT_CLOSE_MAX_IDS = 50

export type AgentChatCloseStatus = 'closed' | 'would_close' | 'not_found' | 'skipped' | 'refused'

/** Why an id was skipped (nothing to close, or busy) or refused (can't be closed here). */
export type AgentChatCloseReason =
  | 'not_open'
  | 'working'
  | 'blocked'
  | 'waiting'
  | 'not_a_chat'
  | 'own_chat'
  | 'other_host'
  | 'unverifiable'
  | 'close_failed'
  | 'tab_replaced'
  | (string & {})

export type AgentChatCloseOutcome = {
  /** The id as the caller typed it. */
  id: string
  status: AgentChatCloseStatus
  /** The conversation's /clear root, when the id named a chat. */
  orcaSessionId?: string
  reason?: AgentChatCloseReason
  message?: string
}

export type AgentChatCloseResult = { results: AgentChatCloseOutcome[] }
