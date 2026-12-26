import { describe, expect, it } from 'vitest'
import { agentRowDisplayDotState } from './agent-row-dot-state'
import type { AgentStatusOrchestrationContext } from './agent-status/contracts/agent-status-types'

function workerRow(orchestration: AgentStatusOrchestrationContext) {
  return {
    state: 'working' as const,
    entry: {
      state: 'working' as const,
      mainAgent: { state: 'done' as const, outcome: 'failure' as const, stateStartedAt: 1 },
      orchestration
    }
  }
}

describe('agentRowDisplayDotState', () => {
  it('shows a running worker as orchestration reports it, not by a failed turn it carries on from', () => {
    const running = { taskId: 't', dispatchId: 'd', dispatchStatus: 'dispatched' as const }
    expect(agentRowDisplayDotState(workerRow(running))).toBe('working')
    expect(
      agentRowDisplayDotState(
        workerRow({ ...running, attention: { categories: ['failure'], requiresAction: true } })
      )
    ).toBe('failed')
    expect(agentRowDisplayDotState(workerRow({ ...running, dispatchStatus: 'failed' }))).toBe(
      'failed'
    )
  })
})
