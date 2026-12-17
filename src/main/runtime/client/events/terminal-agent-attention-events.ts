import type {
  AgentPaneChange,
  AgentTransitionDetector
} from '../../../agent-hooks/observations/agent-transition-detector'
import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'

/** The notice for a pane that just finished or started needing input; null for every other change. */
export function terminalAgentAttentionEvent(change: AgentPaneChange): RuntimeClientEvent | null {
  if (change.kind !== 'moved' || change.from === change.to) {
    return null
  }
  if (change.to !== 'done' && change.to !== 'needs-you') {
    return null
  }
  return {
    type: 'terminalAgentAttention',
    worktreeId: change.workspace.worktreeId,
    edge: { paneKey: change.paneKey, phase: change.to, at: change.transitionAt ?? change.at }
  }
}

/** A paired desktop with a hidden window hears its agents' news only through mirrors it parked. */
export function publishTerminalAgentAttention(
  transitions: Pick<AgentTransitionDetector, 'subscribeHostLists'>,
  emit: (event: RuntimeClientEvent) => void
): () => void {
  return transitions.subscribeHostLists((change) => {
    const event = terminalAgentAttentionEvent(change)
    if (event) {
      emit(event)
    }
  })
}
