import type { AgentJournalTurnOutcome } from '../../agent-status/lifecycle/agent-turn-outcome'
import type { AgentSessionContextUsage } from '../conversation-context/agent-session-context-usage'

export const AGENT_JOURNAL_TURN_LIFECYCLE_STATES = [
  'running',
  'completed',
  'interrupted',
  'unverifiable'
] as const
export type AgentJournalTurnLifecycleState = (typeof AGENT_JOURNAL_TURN_LIFECYCLE_STATES)[number]

export type AgentJournalTurnUsage = {
  credit: number
  originalCredit?: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  quotaPercent?: number
}

export type AgentJournalTurnLifecycle = {
  turnId: string
  state: AgentJournalTurnLifecycleState
  /** Absent/unrecognized verdict means unknown, never success. completed alone proves nothing: provider API errors also finish turns. */
  outcome?: AgentJournalTurnOutcome
  /** A cancellation Orca made only to take a newer message, not a Stop; the next turn answers. */
  steered?: true
  /** Journal key of the user item that opened the turn. A lifecycle row may key
   *  itself when provider output opened a turn with no user item; absent means
   *  an older host. */
  userItemId?: string
  startedAt?: number
  /** Host clock at the send that opened this turn, when one is known. `startedAt`
   *  remains the provider turn-open instant and is never rewritten. */
  requestedAt?: number
  completedAt?: number
  /** The provider's own measured turn duration, preferred over the host interval. */
  durationMs?: number
  /** Per-turn billing recorded by the provider (CodeBuddy rawUsage); absent for other agents. */
  turnUsage?: AgentJournalTurnUsage
  /** What the provider said about its context window during or after this turn.
   *  Usually written by a later revision, since the provider answers after the end. */
  contextUsage?: AgentSessionContextUsage
  /** On a turn a conversation command opened: the provider turn that carried out the command,
   *  once the provider opened one. Nothing else re-derives it after the command settles. */
  providerTurnId?: string
  /** Root turn whose background task notification opened this turn; chained notifications keep the root. */
  originTurnItemId?: string
}
