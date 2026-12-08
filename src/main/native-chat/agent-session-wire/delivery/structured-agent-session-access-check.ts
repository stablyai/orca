import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { StructuredAgentSessionInputNotAdmitted } from './structured-agent-session-input-admission'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'

export function stoppingAgentAccessCheck(
  deps: Pick<StructuredAgentSessionHostDeps, 'assertAgentAccess' | 'logger'>,
  stopAgent: (sessionId: string, ending: { cause: 'evict'; resting: true }) => Promise<void>
): Pick<StructuredAgentSessionHostDeps, 'assertAgentAccess'> {
  const check = deps.assertAgentAccess
  if (!check) {
    return {}
  }
  const deny = async (sessionId: string) => {
    await stopAgent(sessionId, { cause: 'evict', resting: true }).catch((error: unknown) =>
      deps.logger.error('Access-denied child exit is unproven', {
        scope: 'agent-access-stop',
        sessionId,
        error
      })
    )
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
