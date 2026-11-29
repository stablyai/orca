import type { AgentSessionIdleConfirmation } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { AcpStructuredChildren } from './children/acp-structured-child-lifecycle'
import * as childState from './children/acp-structured-child'

/** Idle confirmation for ACP sessions: a live turn or OMP's uncertain background work. */
export function acpConfirmIdle(
  children: AcpStructuredChildren,
  sessionId: string
): Promise<AgentSessionIdleConfirmation> | undefined {
  const session = children.sessions.get(sessionId)
  if (!session || session.connection.exited) {
    return undefined
  }
  // A live turn on a live connection is real work even during long silent waits.
  if (childState.isAcpReadySession(session) && session.turns.running) {
    return Promise.resolve('busy')
  }
  // A backgrounded task running on the provider outlives its turn's end.
  const backgrounded = session.lane?.translator?.backgroundTasks.runningIds.length ?? 0
  if (backgrounded > 0) {
    return Promise.resolve('busy')
  }
  // OMP cannot prove that a finished parent has no background work or pending results.
  return session.spec.agent === 'omp' ? Promise.resolve('unknown') : undefined
}
