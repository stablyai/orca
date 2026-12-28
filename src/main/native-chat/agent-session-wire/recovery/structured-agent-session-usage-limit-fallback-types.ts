import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'

/** Where a move goes: an agent, and the model and effort it runs when set (else its default). */
export type UsageLimitFallbackEntry = { agent: StructuredAgentId; model?: string; effort?: string }

/** Where a chat ran before its move: any agent, as a chat may run on one outside its list. */
export type UsageLimitFallbackFrom = { agent: string; model?: string; effort?: string }

/** The chats a host moves on a usage limit; the bots' wiring answers for the chats it owns. */
export type UsageLimitProviderFallback = {
  /** Where `record`'s chat may move on a usage limit, nearest first; none when it has no list. */
  candidates: (record: AgentSessionRecord) => readonly UsageLimitFallbackEntry[]
  /** The send `clientMessageId` that moves the chat from `from` to `to` is about to go; only the
   *  switch that send commits is Orca's, however late it lands. */
  begin: (
    sessionId: string,
    to: UsageLimitFallbackEntry,
    clientMessageId: string,
    from?: UsageLimitFallbackFrom,
    /** The turn whose limit the move continues. */
    turnItemId?: string
  ) => void
  /** The host took that send for `record`'s chat: it moved, though a move to another agent
   *  switches harness later. */
  sent?: (record: AgentSessionRecord, clientMessageId: string) => void
  /** That send did not move the chat. */
  abort: (sessionId: string, clientMessageId: string) => void
  /** The send of a recorded move that continued `turnItemId`, saved so a restart still finds it. */
  movedOn?: (record: AgentSessionRecord, turnItemId: string) => string | undefined
}

export type UsageLimitProviderFallbackDeps = {
  usageLimitProviderFallback?: UsageLimitProviderFallback
}
