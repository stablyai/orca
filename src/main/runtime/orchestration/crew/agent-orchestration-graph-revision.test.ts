import { describe, expect, it } from 'vitest'
import type { AgentStatusOrchestrationContext } from '../../../../shared/agent-status/contracts/agent-status-types'
import { AgentOrchestrationGraphRevision } from './agent-orchestration-graph-revision'

function makeContext(role: 'worker' | 'coordinator'): AgentStatusOrchestrationContext {
  return {
    role,
    dispatchId: 'disp-1',
    taskId: 'task-1',
    runId: 'run-1',
    status: 'running',
    depth: 1
  } as unknown as AgentStatusOrchestrationContext
}

describe('AgentOrchestrationGraphRevision', () => {
  it('omits payload when revision matches and rebuilds immediately on invalidate, session revision change, or TTL expiry', () => {
    let now = 1_000
    let sessionRevision = 1
    let current: Record<string, AgentStatusOrchestrationContext> = {
      'tab-1:leaf-1': makeContext('worker')
    }
    const cache = new AgentOrchestrationGraphRevision(
      { buildByPaneKey: () => current },
      { cacheTtlMs: 1_000, now: () => now, getSessionRevision: () => sessionRevision }
    )

    const first = cache.since(undefined)
    expect(first.agentOrchestrationByPaneKey).toEqual(current)
    expect(first.agentOrchestrationRevision).toBe(1)

    // Within TTL and no invalidation: returns matching revision without payload.
    now = 1_400
    expect(cache.since(first.agentOrchestrationRevision)).toEqual({
      agentOrchestrationRevision: first.agentOrchestrationRevision
    })

    // Session-record revision bump forces an immediate rebuild even inside the TTL window.
    sessionRevision = 2
    current = { 'tab-1:leaf-1': makeContext('coordinator') }
    now = 1_500
    const afterSession = cache.since(first.agentOrchestrationRevision)
    expect(afterSession.agentOrchestrationRevision).toBe(2)
    expect(afterSession.agentOrchestrationByPaneKey).toEqual(current)

    // Explicit invalidation (DB / status / leaf change) forces an immediate rebuild inside TTL.
    current = { 'tab-1:leaf-1': makeContext('worker') }
    cache.invalidate()
    now = 1_600
    const afterInvalidate = cache.since(afterSession.agentOrchestrationRevision)
    expect(afterInvalidate.agentOrchestrationRevision).toBe(3)
    expect(afterInvalidate.agentOrchestrationByPaneKey).toEqual(current)

    // TTL expiry picks up time-driven changes without an explicit invalidation.
    current = { 'tab-1:leaf-1': makeContext('coordinator') }
    now = 2_700
    const afterTtl = cache.since(afterInvalidate.agentOrchestrationRevision)
    expect(afterTtl.agentOrchestrationRevision).toBe(4)
    expect(afterTtl.agentOrchestrationByPaneKey).toEqual(current)
  })
})
