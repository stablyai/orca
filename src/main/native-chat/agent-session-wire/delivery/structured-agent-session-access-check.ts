import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { StructuredAgentSessionInputNotAdmitted } from './structured-agent-session-input-admission'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'

export function stoppingAgentAccessCheck(
  check: StructuredAgentSessionHostDeps['assertAgentAccess'],
  stopAgent: (sessionId: string) => Promise<void>
): Pick<StructuredAgentSessionHostDeps, 'assertAgentAccess'> {
  if (!check) {
    return {}
  }
  const deny = async (sessionId: string) => {
    await stopAgent(sessionId)
    throw new StructuredAgentSessionInputNotAdmitted({
      state: 'rejected',
      ...agentSessionFailureWords(
        agentSessionFailureFact('projectAgentAccessDenied', { neverReachedAgent: true }),
        { surface: 'rejection' }
      )
    })
  }
  return {
    assertAgentAccess: (record) => {
      try {
        return check(record)?.catch(() => deny(record.sessionId))
      } catch {
        return deny(record.sessionId)
      }
    }
  }
}
