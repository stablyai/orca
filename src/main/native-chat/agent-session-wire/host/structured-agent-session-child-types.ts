import type { AgentModelCatalogSource } from '../../agent-model-catalog/agent-model-catalog-service-contract'
import type { AgentSessionStopOutcome } from '../providers/structured-agent-session-adapter-stop'
import type { SubmissionRejectionFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionAccountHome as AccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { DeferredStructuredAgentSessionEventSink } from '../journal-ingress/structured-agent-session-event-sink'
import type { JournalStopSettle } from '../../agent-session-journal/queued-messages/queued-message-pause-marks'
import type { StructuredAgentSessionProviderChildPhase } from '../providers/structured-agent-session-adapter'
import type { StructuredAgentSessionStopCause } from '../termination/structured-agent-session-stop-cause'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'

export type StructuredAgentSessionProviderChildIdentity = {
  readonly generation: string | null
  readonly fence: number
}

/** Bound to the exact child: once closing, input stays stopped and later operations join. */
export type StructuredAgentSessionChildClose = {
  /** Retain the first Stop cause through all joined requests. */
  readonly cause: StructuredAgentSessionStopCause
  /** Quit leftovers recover as crash state on next open. */
  readonly quit?: true
  /** Caller confirmed the child was idle before stopping it (idle sweep/release or idle quit). */
  readonly resting?: true
  readonly reason: string | null
  readonly failure?: SubmissionRejectionFact
  stopOutcome?: AgentSessionStopOutcome
  /** Fold Stop before settling work; repeated unnamed personal closes reopen settlement. */
  recorded: Promise<JournalStopSettle | null>
  /** Order child exit at the Stop request; repeated requests advance this boundary. */
  requestedAt: AgentJournalCursor
}

/** Written only by structured-agent-session-provider-child. */
export type StructuredAgentSessionProviderChild = StructuredAgentSessionProviderChildIdentity & {
  pendingAccountMove?: { submissions: Set<string>; turnItemId: string; label: string }
  /** No input or authoritative options until host open settles. */
  phase: StructuredAgentSessionProviderChildPhase
  /** Immutable, memory-only opening send ID; distinguishes its restart from another start. */
  readonly startedFor?: string
  /** Launch-time permission mode, memory-only (updated if a first-start Auto falls back to Ask). */
  permissionMode?: AgentChatPermissionChoice
  /** The account home it was launched under, in memory only; absent when its adapter reports none. */
  readonly accountHome?: AccountHome
  /** The saved account it launched on, when its home can't tell (memory only). */
  readonly accountKey?: string
  /** Host timestamp (or reattached process start time) for distinguishing later manual switches. */
  readonly launchedAt?: number
  /** Provider manual-switch floor captured at acquire time (finite only when auto-switch was on). */
  readonly manualSwitchFloor?: number
  /** Latched once a later manual choice or account removal advances past this child's launch. */
  manualSwitchRetired?: boolean
  /** The launch source that may publish observations for this child. */
  readonly catalogSource?: AgentModelCatalogSource
  /** Read adapter-held sends at each decision. */
  readonly heldSends?: () => ReadonlySet<string> | undefined
  readonly exitObservation?: DeferredStructuredAgentSessionEventSink['exitObservation']
  /** Set synchronously if this child's adapter reported a lost relay outcome before serialized close finished. */
  outcomeLost?: true
  close?: StructuredAgentSessionChildClose
}
