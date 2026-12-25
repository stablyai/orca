// Which saved account a child launched on, for an agent whose saved accounts swap one login inside
// one home, so the home alone can't tell them apart.

import type * as ProviderOpen from '../startup/structured-agent-session-provider-open-contract'
import type { SubmissionRejectionFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { StructuredAgentSessionGoneRun } from '../host/structured-agent-session-conversation-open'
import type { StructuredAgentSessionExternalHistoryAdvanceInput } from '../host/structured-agent-session-idle-child-history-refresh'
import type { StructuredAgentSessionAdapterPermission } from './structured-agent-session-adapter-permission'
import type { StructuredAgentSessionAdapterStop } from './structured-agent-session-adapter-stop'

export type StructuredAgentSessionAdapterAccount = {
  /** The account key a start of this session would record now; a running child whose
   *  `accountKey` differs launched on another account. Null when the agent has none. */
  launchAccountKey?(sessionId: string): string | null
  /** Whether a running child's auth was retired and should recycle once idle (including same-account retirement). */
  launchAuthRetired?(sessionId: string): boolean
  /** Whether the child's auth config/credentials were replaced, counting as an account switch for keyless launches. */
  launchAuthSwitched?(sessionId: string): boolean
  /** Reconciles an at-rest journal with external provider transcript changes on disk (no child). */
  reconcileAtRestHistory?(input: StructuredAgentSessionGoneRun): Promise<void>
  /** Read-only proof that external transcript history advanced past an idle child's last commit. */
  proveExternalHistoryAdvance?(
    input: StructuredAgentSessionExternalHistoryAdvanceInput
  ): Promise<((signal?: AbortSignal) => Promise<boolean>) | undefined>
  /** Drops what reconciling cached for a closed chat. */
  forgetAtRestHistory?(sessionId: string): void
}

/** How a provider stops, changes the permission mode of, and names the account of its children. */
export type StructuredAgentSessionAdapterControls = StructuredAgentSessionAdapterStop &
  StructuredAgentSessionAdapterPermission &
  StructuredAgentSessionAdapterAccount

export type WorkspaceProcessTreeExitEvidence = {
  /** True when exit was inferred solely from root pipe/stdio EOF without process-tree proof. */
  inheritedPipeOnly?: boolean
  /** Process group ID of the spawned provider root when known. */
  pgid?: number
  /** Observed descendant PIDs of the provider process tree when known. */
  descendantPids?: readonly number[]
}

/** Readiness never waits for optional option reports. */
export type StructuredAgentSessionOptionsReportedEvent =
  ProviderOpen.StructuredAgentSessionProviderOpenResult & {
    type: 'options-reported'
    sessionId: string
    fence: number
    acquisitionGeneration: string
  }

/** A logical failure stops input immediately; only a later ended event proves writer death. */
export type StructuredAgentSessionRetiringEvent = {
  type: 'retiring'
  sessionId: string
  reason: string
  failure: SubmissionRejectionFact
  fence: number
  acquisitionGeneration: string
  observedAt: number
}

export type StructuredAgentSessionProviderChildPhase = 'starting' | 'ready'

export type RestartAccountCheck = (key: string | undefined, apiKey?: boolean) => boolean

/** `cardId`: the queued card a restart send became, which keeps it through each redelivery. */
export type RestartSelection = {
  messageId: string
  cardId?: string
  current: RestartAccountCheck
}
