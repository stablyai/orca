// Adapters provide stable provider keys; the assembler owns journal identities and lifecycle rules.
// Only turn.open creates turns. Rejected admission changes nothing: retry backpressure, not failed/closed.
// Settled rows never regress; external Stop cancels text/prompts but leaves calls for provider settlement.
// Each provider child gets a new generation; session.ended rejects all later events.

import type { AgentSessionTurnRetryActivity } from '../../../shared/agent-session/agent-session-wire'
import type { AgentSessionContextUsage } from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type {
  AgentJournalApprovalItem,
  AgentJournalApprovalSubject,
  AgentJournalItemBody,
  AgentJournalProducerLinkage,
  AgentJournalPromptCancelCause,
  AgentJournalQuestionItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import type { AgentJournalTurnOutcome } from '../../../shared/agent-status/lifecycle/agent-turn-outcome'
import type { StructuredAgentSessionTurnVerdict } from '../agent-session-wire/termination/structured-agent-session-stale-turn-verdict'

/** The assembler owns turn rows; prompts travel as requests. */
type ProviderTimelineItemBody = Exclude<
  AgentJournalItemBody,
  { kind: 'turn' | 'approval' | 'question' }
>

export type ProviderTimelineRequestBody = AgentJournalApprovalItem | AgentJournalQuestionItem

export type ProviderTimelineTextChannel = 'assistant' | 'reasoning'

export type ProviderTimelineJoin = {
  thread?: string
  /** Absent uses the open turn. */
  turn?: string
  /** Placement recovered from an existing journal row without reversing provider keys. */
  scope?: AgentJournalTurnScope
  /** Related provider items supply saved placement at the write position. */
  scopeItems?: readonly string[]
}

/** A withdrawal with no cause records `aborted`: Orca cannot tell why the agent dropped it. */
export type ProviderTimelineWithdrawalCause = Extract<
  AgentJournalPromptCancelCause,
  'turnEnded' | 'agentEnded'
>

/** Named items share full-snapshot rows; anonymous streams create a message each time they start. */
export type ProviderTimelineTextItem = { id: string } | { stream: string }

type Produced = {
  producer?: AgentJournalProducerLinkage
}

type Joined = { join?: ProviderTimelineJoin }
/** A call update whose start this run never read (its replay was cut): the saved row's name and
 *  input stand, as does its output when the update has none. */
type SavedCall = { keepsSavedCall?: true }

export type ProviderTimelineEvent =
  /** Bind the send to an unclaimed open turn, otherwise the next; join.turn names its opener. */
  | {
      type: 'input.accepted'
      clientMessageId: string
      requestedAt: number
      join?: ProviderTimelineJoin
    }
  /** Mint a turn ID only when the provider supplies none. */
  | { type: 'turn.open'; turn?: string; at: number; originCallIds?: string[] }
  /** Settle residual work even for ended turns; preserve their verdict and newer turns’ text/activity. */
  | {
      type: 'turn.end'
      turn?: string
      at: number
      state: 'completed' | 'interrupted'
      /** Absent provider verdict remains unknown. */
      outcome?: AgentJournalTurnOutcome
      /** A cancellation Orca made only to take a newer message (AgentJournalTurnLifecycle). */
      steered?: true
      /** Silence ended it, not the agent (AgentJournalTurnLifecycle). */
      endInferred?: true
      durationMs?: number
    }
  /** Background-task messages outlive their initiating call/turn and become unverifiable on session end. */
  | ({ type: 'item.open'; item: string; body: ProviderTimelineItemBody } & Produced &
      Joined &
      SavedCall)
  /** Full snapshot; settled tools retain terminal bodies. */
  | ({
      type: 'item.update'
      item: string
      body: ProviderTimelineItemBody
      /** Progress on a running call can arrive between chunks of the same anonymous message. */
      keepsOpenText?: true
      /** ACP startup retries a lost-session warning by visible semantic identity. */
      lossWarning?: true
    } & Produced &
      Joined &
      SavedCall)
  /** Terminal snapshot replaces text streamed under the same item ID. */
  | ({ type: 'item.close'; item: string; body: ProviderTimelineItemBody } & Produced &
      Joined &
      SavedCall)
  | ({
      type: 'text.delta'
      item: ProviderTimelineTextItem
      /** An intervening message ended this anonymous stream without a channel switch. */
      startsMessage?: true
      channel: ProviderTimelineTextChannel
      text: string
    } & Produced &
      Joined)
  /** The complete current text, including corrections to previously streamed content. */
  | ({
      type: 'text.snapshot'
      item: { id: string }
      channel: ProviderTimelineTextChannel
      text: string
      complete: boolean
    } & Produced &
      Joined)
  /** Final text overrides accumulated deltas; join must match the same item. */
  | ({ type: 'text.close'; item: ProviderTimelineTextItem; text?: string } & Joined)
  /** A request that outlives its turn stays pending until answered or withdrawn. */
  | ({
      type: 'request.open'
      request: string
      body: ProviderTimelineRequestBody
      outlivesTurn?: true
      /** Notified when admission or journal resolution drops the open (excluding `request-pending`). */
      onDropped?: () => void
    } & Produced &
      Joined)
  /** Withdraw only unanswered requests. `cause` names a Stop or exit the provider knows ended them. */
  | { type: 'request.withdrawn'; request: string; cause?: ProviderTimelineWithdrawalCause }
  /** Replace an answered approval's subject, keeping the answer; unanswered requests stay as they are. */
  | { type: 'request.subject'; request: string; subject: AgentJournalApprovalSubject }
  /** Use the named turn, otherwise open turn, otherwise last turn. */
  | ({ type: 'context.usage'; usage: AgentSessionContextUsage } & Joined)
  | {
      type: 'activity'
      text: string | null
      retry?: AgentSessionTurnRetryActivity
      /** Scope live activity updates/clears to one open provider turn so a late callback cannot touch a newer turn. */
      turn?: string
    }
  /** Unmodeled traffic uses the bounded fallback row. */
  | ({
      type: 'provider.frame'
      frameKind: string
      payload: unknown
      /** Content of a running call's progress, which can arrive inside an anonymous message. */
      keepsOpenText?: true
    } & Produced &
      Joined)
  /** Record only host-provable session-end outcomes. */
  | {
      type: 'session.ended'
      verdict: StructuredAgentSessionTurnVerdict
      /** Contact-loss time for work still running. */
      endedAt?: number
    }
