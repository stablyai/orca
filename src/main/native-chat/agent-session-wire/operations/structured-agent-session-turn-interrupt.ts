import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionObservedWork } from '../observations/structured-agent-session-observed-work'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import type { AgentSessionCancelOutcome } from '../providers/structured-agent-session-adapter-stop'

export function structuredSessionSupportsTurnInterrupt(
  store: Pick<AgentSessionRecordStore, 'getConversation'>,
  adapter: StructuredAgentSessionAdapter,
  sessionId: string
): boolean {
  if (!adapter.interruptTurn) {
    return false
  }
  const agent = store.getConversation(sessionId)?.provider
  return adapter.supportsTurnInterrupt?.(sessionId, agent) ?? true
}

export async function interruptStructuredSessionTurn(input: {
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
  adapter: StructuredAgentSessionAdapter
  currentWork: (sessionId: string) => Promise<StructuredAgentSessionObservedWork | null>
  sessionId: string
  turnId?: string
  acknowledgedTurnId?: string
  endsCommand?: true
}): Promise<AgentSessionCancelOutcome> {
  const { sessions, adapter, currentWork, sessionId, turnId, acknowledgedTurnId } = input
  const session = sessions.get(sessionId)
  const child = session?.child
  if (!session || !child || child.phase !== 'ready' || child.close || !adapter.interruptTurn) {
    return { cancelled: false, refusal: { turnNotRunning: true } }
  }
  const resolvedTurnId =
    turnId ??
    (await currentWork(sessionId))?.activeTurnId() ??
    adapter.liveTurnId?.(sessionId) ??
    null
  if (!resolvedTurnId) {
    return { cancelled: false, refusal: { turnNotRunning: true } }
  }
  if (acknowledgedTurnId === resolvedTurnId) {
    return { cancelled: true, turnId: resolvedTurnId }
  }
  return adapter.interruptTurn({
    sessionId,
    turnId: resolvedTurnId,
    fence: child.fence,
    ...(input.endsCommand ? { endsCommand: true } : {})
  })
}
