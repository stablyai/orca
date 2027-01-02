import type { AgentSessionForkedFromMark } from '../conversation-naming/agent-session-fork-name'
import type { AgentSessionProviderContextBoundary } from '../conversation-context/agent-session-provider-context'
import type { AgentSessionCompactionTokens } from '../conversation-context/agent-session-compaction'
import type { AgentSessionHarnessSwitchRow } from '../lifecycle/provider-switch/agent-session-provider-switch'
import type { AgentJournalTurnLifecycle } from './agent-journal-turn-lifecycle'
import type {
  AgentJournalBoundedPayload,
  AgentJournalThreadGoalState
} from './agent-session-journal-types'

export type AgentGoalStopEvidence = { goalId: string; hostStamp: string }
export type AgentJournalGoalStopRecovery = {
  id: string
  fence: number
  evidence?: AgentGoalStopEvidence
}

export type AgentJournalStatusItemFields = {
  kind: 'status'
  /** Optional display hints; unknown values retain the ordinary text fallback. */
  presentation?: string
  contextClear?: AgentSessionProviderContextBoundary
  tone?: string
  /** Legacy carrier of a turn record: written by hosts before v3, and published
   *  to clients that predate the `turn` item. New code reads turns through
   *  `readAgentJournalTurn`, never this field. */
  turnLifecycle?: AgentJournalTurnLifecycle
  /** Additive fallback for provider traffic this host cannot model yet. Older
   *  clients still render `text`; newer clients expose the bounded frame. */
  providerFrame?: {
    provider: string
    kind: string
    payload: AgentJournalBoundedPayload
  }
  /** Present on thread-goal transitions; absent on rows from older hosts. */
  threadGoal?: AgentJournalThreadGoalState
  /** Unconfirmed work, rebound to the current fence only by the reopened provider session. */
  goalStopRecovery?: AgentJournalGoalStopRecovery
  /** On the row about a reply Orca's own stop cut off: why Orca stopped. Its cause is open (a newer
   *  host may name one this build does not know), so read it with `readAgentSessionOrcaStop`. */
  orcaStop?: { cause: string }
  /** On the derived "Forked from" row: the chat this one was forked from. */
  forkedFrom?: AgentSessionForkedFromMark
  /** On a harness-switched divider row: which harnesses the chat switched between. */
  harnessSwitch?: AgentSessionHarnessSwitchRow
  /** On a compaction divider: the context sizes the provider reported around it. */
  compaction?: AgentSessionCompactionTokens
  /** Set on a root `providerRetrying` row when the host also published live retry activity; clients hide it. */
  liveRetryShown?: true
  /** On a CI result line: when Orca recorded the result, earlier than the row when the line waited for a turn to end. */
  ciResultAt?: number
}
