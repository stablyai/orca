import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { AgentStatusObservation } from '#shared/agent-status/contracts/agent-status-observation'
import type { ProgramStatusFacet } from '#shared/program-status/facet'
import type { RowAgentIdentity } from '../../identity/pane-agent-identities'

export type EnrichedAgentHookEventPayload = AgentHookEventPayload & {
  paneSleep?: { ptyId: string; incarnationId?: string }
  /** Live acknowledgement of the matching renderer retirement; never cached. */
  authorityRestartId?: string
  /** Live Claude /clear boundary; published only, never stored, persisted, or sent over IPC. */
  sessionCleared?: true
  receivedAt: number
  /** Persisted evidence age survives replay; absent values fall back to receivedAt, which tracks delivery order. */
  evidenceObservedAt?: number
  stateStartedAt: number
  /** Server-stamped main-agent turn start; absent until a live boundary establishes it. */
  turnStartedAt?: number
  /** Last explicit main-agent submission, retained through autonomous turns. */
  personSentAt?: number
  /** Runtime provenance and ordering, including hook/OSC precedence. */
  observation?: AgentStatusObservation
  /** Hydrated work remains unconfirmed until reconciled; this marker is never persisted. */
  restoredUnconfirmed?: true
  /** User-hidden resume identity retained solely for destructive liveness checks. */
  retainedForLiveness?: true
  /** OSC 7501 facet stitched at publication, never persisted. */
  programStatus?: ProgramStatusFacet
  /** Facet-only publication; state readers must not infer a transition. */
  programStatusOnly?: true
  /** Temporary external wait reason stitched at publication, never persisted. */
  waitReason?: string
  /** Wait-reason-only publication; state readers must not infer a transition. */
  waitReasonOnly?: true
  /** A settled agent id republished to window readers; never a transition or hook event. */
  identityOnly?: true
  /** The conversation's terminal agent id on this host, named when the row's provider key
   *  changed; publication copies it. Never persisted. */
  agentIdentity?: RowAgentIdentity
  /** The lead's full final reply for the turn `leadTurnKey` names; main-process only, never persisted or published. */
  acceptedReply?: { text: string; leadTurnKey: number }
}

/** A row this server stamped; tracker callbacks see only the shared payload type. */
export function isServerRow(row: AgentHookEventPayload): row is EnrichedAgentHookEventPayload {
  return (
    'receivedAt' in row &&
    typeof row.receivedAt === 'number' &&
    'stateStartedAt' in row &&
    typeof row.stateStartedAt === 'number'
  )
}
