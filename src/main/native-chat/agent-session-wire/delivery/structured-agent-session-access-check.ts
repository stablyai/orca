import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { StructuredAgentSessionInputNotAdmitted } from './structured-agent-session-input-admission'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

export function stoppingAgentAccessCheck(
  deps: Pick<StructuredAgentSessionHostDeps, 'assertAgentAccess' | 'logger'>,
  bindRetirement: (record: AgentSessionRecord) => () => Promise<void>
): Pick<StructuredAgentSessionHostDeps, 'assertAgentAccess'> {
  const check = deps.assertAgentAccess
  if (!check) {
    return {}
  }
  const deny = async (sessionId: string, retire: () => Promise<void>) => {
    await retire().catch((error: unknown) =>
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
      const retire = bindRetirement(record)
      try {
        return check(record)?.catch(() => deny(record.sessionId, retire))
      } catch {
        return deny(record.sessionId, retire)
      }
    }
  }
}
