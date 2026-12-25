// What an adapter reports of a send or command: accepted, admitted, rejected, or unknown, never a guess.
import type { AgentJournalAnsweredTurnIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalDispatchRejection } from '../../../../shared/agent-session/failures/agent-session-failure-words'

/** Commands may answer in place without echoing provider items. */
export type AgentSessionCommandAdmission =
  | AgentSessionDispatchOutcome
  | { state: 'accepted'; providerIdentity: null }

/** Execution evidence only, never picker defaults; steers report their running turn’s choices. */
export type AgentSessionRanOptionsEvidence = { ranOptions?: Readonly<Record<string, string>> }

export type AgentSessionDispatchOutcome =
  | ({
      state: 'accepted'
      providerIdentity: AgentJournalItemIdentity
      /** The running turn it joined, which another send opened. */
      answeredInTurn?: AgentJournalAnsweredTurnIdentity
    } & AgentSessionRanOptionsEvidence)
  /** Transport admission stays pending until provider acknowledgement; elapsed time never proves unknown delivery. */
  | ({ state: 'admitted' } & AgentSessionRanOptionsEvidence)
  /** Generate rejection words with agentSessionFailureWords; answeredInTurn identifies an already-ended answering turn. */
  | ({
      state: 'rejected'
      answeredInTurn?: AgentJournalAnsweredTurnIdentity
    } & AgentJournalDispatchRejection)
  /** Unsettled calls never authorize automatic resend. */
  | { state: 'unknown'; reason: string }

export type WorkspaceProcessTreeExitEvidence = {
  /** True when exit was inferred solely from root pipe/stdio EOF without process-tree proof. */
  inheritedPipeOnly?: boolean
  /** Process group ID of the spawned provider root when known. */
  pgid?: number
  /** Observed descendant PIDs of the provider process tree when known. */
  descendantPids?: readonly number[]
}
