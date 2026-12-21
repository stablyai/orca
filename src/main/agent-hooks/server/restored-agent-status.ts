import type { HostTurnRecord } from '../../../shared/agent-hook-listener/listener-event'
import type { TerminalAgent } from '../../../shared/agent-status/identity/terminal-agent'
import type { ParsedAgentStatusPayload } from '../../../shared/agent-status/contracts/agent-status-types'

/** The last report of a pane's agent, restored from disk; one shape for the reattach readers. */
export type RestoredAgentStatus = Pick<
  ParsedAgentStatusPayload,
  'state' | 'mainAgent' | 'sessionBoundary' | 'agentType'
> & {
  /** Retained across restatements; a session boundary that keeps it is a rest, not a startup. */
  turnEndedAt?: number
  /** The event that wrote the row; a session start/end restates the previous row's turn end. */
  hookEventName?: string
  /** A carried end has no completed turn for the row's own current turn key, or came from a boundary. */
  hostTurn?: HostTurnRecord
  /** Relay rows carry no hostTurn; this marks a turn end carried from a session boundary or another turn. */
  turnEndCarried?: true
}

/** The hook agent a foreground launch maps to: Claude's team and OpenClaude modes report as claude. */
export function hookAgentForTerminalAgent(agent: TerminalAgent | null): string | null {
  if (agent === null) {
    return null
  }
  return agent === 'claude-agent-teams' || agent === 'openclaude' ? 'claude' : agent
}

/** A row without any host-turn record whose turn ended before this process started belongs to a predecessor. */
export function carriedEndPredatesProcess(
  report: Pick<RestoredAgentStatus, 'turnEndedAt' | 'hostTurn'>,
  processStartedAt: number | null
): boolean {
  return (
    report.hostTurn === undefined &&
    report.turnEndedAt !== undefined &&
    processStartedAt !== null &&
    report.turnEndedAt < processStartedAt
  )
}
