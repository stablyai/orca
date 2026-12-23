import { describe, expect, it } from 'vitest'
import { agentSessionFailureFact } from './agent-session-failure'
import { agentSessionFailureStatedByRow } from './agent-session-visible-failures'

describe('agentSessionFailureStatedByRow', () => {
  it('states a rejection only when the row has the same cause, ignoring host-only flags', () => {
    const rowFact = agentSessionFailureFact('startFailed', {
      failedMcpServer: 'linear',
      startFinal: true
    })
    const sameRejection = agentSessionFailureFact('startFailed', {
      failedMcpServer: 'linear',
      neverReachedAgent: true
    })
    const differentRejection = agentSessionFailureFact('startFailed', {
      failedMcpServer: 'github',
      neverReachedAgent: true
    })

    expect(agentSessionFailureStatedByRow(sameRejection, [rowFact])).toBe(true)
    expect(agentSessionFailureStatedByRow(differentRejection, [rowFact])).toBe(false)
  })
})
