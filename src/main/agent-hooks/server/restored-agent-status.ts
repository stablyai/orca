import type { ParsedAgentStatusPayload } from '../../../shared/agent-status/contracts/agent-status-types'

/** The last report of a pane's agent, restored from disk; one shape for the reattach readers. */
export type RestoredAgentStatus = Pick<
  ParsedAgentStatusPayload,
  'state' | 'mainAgent' | 'sessionBoundary'
> & {
  /** Retained across restatements; a session boundary that keeps it is a rest, not a startup. */
  turnEndedAt?: number
  /** The event that wrote the row; a session start/end restates the previous row's turn end. */
  hookEventName?: string
  /** A carried end has no completed turn for the row's own current turn key. */
  hostTurn?: { currentTurnKey: string; completed?: { turnKey: string } }
}
