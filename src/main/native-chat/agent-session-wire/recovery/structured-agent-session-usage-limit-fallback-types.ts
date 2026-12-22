import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'

/** Where a move goes: an agent, and the model and effort it runs when set (else its default). */
export type UsageLimitFallbackEntry = { agent: StructuredAgentId; model?: string; effort?: string }

/** The chats a host moves on a usage limit; the bots' wiring answers for the chats it owns. */
export type UsageLimitProviderFallback = {
  /** Where `record`'s chat may move on a usage limit, nearest first; none when it has no list. */
  candidates: (record: AgentSessionRecord) => readonly UsageLimitFallbackEntry[]
  /** The send `clientMessageId` that moves the chat to `to` is about to go; only the switch that
   *  send commits is Orca's, however late it lands. */
  begin: (sessionId: string, to: UsageLimitFallbackEntry, clientMessageId: string) => void
  /** That send did not move the chat. */
  abort: (sessionId: string) => void
}

export type UsageLimitProviderFallbackDeps = {
  usageLimitProviderFallback?: UsageLimitProviderFallback
}
