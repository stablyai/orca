import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  AgentPhase,
  AgentTransition
} from '../../../shared/agent-status/lifecycle/agent-transitions'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'

export type AgentPaneWorkspace = { worktreeId: string; sshHostId: ExecutionHostId | null }

export type AgentPaneChange =
  /** Existing status seeds observation without reporting a new transition. */
  | {
      kind: 'seeded'
      paneKey: string
      workspace: AgentPaneWorkspace
      phase: AgentPhase
      at: number
      /** An initial idle title may follow no turn at all. */
      fromTitle?: true
    }
  /** Emitted for every non-seeded hook observation, even without a phase change. */
  | {
      kind: 'observed'
      renewedAttention?: true
      paneKey: string
      workspace: AgentPaneWorkspace | null
      phase: AgentPhase
      at: number
    }
  | {
      kind: 'moved'
      paneKey: string
      workspace: AgentPaneWorkspace
      from: AgentPhase
      to: AgentPhase
      at: number
      transition: AgentTransition | null
    }

export type TrackedPane = {
  workspace: AgentPaneWorkspace
  phase: AgentPhase
  state?: AgentStatusIpcPayload['state']
  stateStartedAt?: number
  turnEndedAt?: number
}

export function recordAttention(pane: TrackedPane, row: AgentStatusIpcPayload): boolean {
  // Waiting and blocked share a phase, as do consecutive finishes without a working row.
  if (pane.phase === 'needs-you') {
    const changed =
      pane.state !== undefined &&
      (pane.state !== row.state || pane.stateStartedAt !== row.stateStartedAt)
    pane.state = row.state
    pane.stateStartedAt = row.stateStartedAt
    return changed
  }
  if (pane.phase === 'done' && row.turnEndedAt !== undefined) {
    const previous = pane.turnEndedAt
    if (previous === undefined || row.turnEndedAt > previous) {
      pane.turnEndedAt = row.turnEndedAt
      return previous !== undefined
    }
  }
  return false
}
