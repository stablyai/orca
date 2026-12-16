import { expect, it } from 'vitest'
import { agentSessionRefusalFailure } from '../../../../shared/agent-session/failures/agent-session-write-failure'
import type { AgentSessionTurnContext } from './structured-agent-session-turns'
import { performThreadGoalChange } from './structured-agent-session-thread-goal'

function contextRejecting(goalsDisabled: boolean): AgentSessionTurnContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a clear reads only these members.
  return {
    sessionId: 'session-1',
    fence: 1,
    agent: 'codex',
    agents: { capabilities: () => ({ threadGoal: true }) },
    adapter: {
      changeThreadGoal: async () => ({
        ok: false,
        rejected: 'goals feature is disabled',
        ...(goalsDisabled ? { goalsDisabled: true } : {})
      })
    }
  } as unknown as AgentSessionTurnContext
}

it('sends a goals-off rejection as goalsDisabled and keeps it through the client reader', async () => {
  for (const [goalsDisabled, reason] of [
    [true, 'goalsDisabled'],
    [false, 'providerRejected']
  ] as const) {
    const outcome = await performThreadGoalChange(contextRejecting(goalsDisabled), {
      clientOperationId: 'op-1',
      change: { kind: 'clear' }
    })
    if (outcome.ok) {
      throw new Error('expected a refusal')
    }
    const wire = JSON.parse(JSON.stringify(outcome.refusal))
    expect(agentSessionRefusalFailure(wire)).toEqual({
      kind: 'refused',
      code: 'agent_session_operation_invalid',
      details: { reason }
    })
  }
})
