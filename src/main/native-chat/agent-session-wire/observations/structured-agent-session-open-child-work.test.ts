import { describe, expect, it } from 'vitest'
import type { AgentChildWorkEvidence } from '../../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import { StructuredAgentSessionOpenChildWork } from './structured-agent-session-open-child-work'

function liveEdge(
  id: string,
  options: { runId?: string; restart?: boolean } = {}
): AgentChildWorkEvidence {
  return {
    type: 'live',
    observedAt: 1,
    ...(options.restart ? { restart: true as const } : {}),
    child: {
      handle: {
        idKind: 'task_id',
        id,
        ...(options.runId !== undefined ? { runId: options.runId } : {})
      },
      kind: id.startsWith('command:') ? 'command' : 'agent',
      residency: 'background',
      state: 'working',
      stoppable: false
    }
  }
}

function endedEdge(id: string, runId?: string): AgentChildWorkEvidence {
  return {
    type: 'ended',
    observedAt: 2,
    handle: {
      idKind: 'task_id',
      id,
      ...(runId !== undefined ? { runId } : {})
    },
    outcome: 'succeeded'
  }
}

describe('StructuredAgentSessionOpenChildWork history bounds', () => {
  it('keeps run-bearing fences intact across runless command: churn and mints fresh restart tokens', () => {
    const tracker = new StructuredAgentSessionOpenChildWork()
    const sessionId = 'pi-session'

    // Seed one closed run-bearing child that must stay fenced against late live edges.
    tracker.observe(sessionId, [
      liveEdge('fenced-run', { runId: 'r-1' }),
      endedEdge('fenced-run', 'r-1')
    ])

    // Churn 2,000 runless command: handles through start -> end.
    for (let index = 0; index < 2000; index += 1) {
      const id = `command:proc_${index}`
      tracker.observe(sessionId, [liveEdge(id, { restart: true }), endedEdge(id)])
    }

    // Runless terminal commands must not occupy or evict closed run-bearing history.
    tracker.observe(sessionId, [liveEdge('fenced-run', { runId: 'r-1' })])
    expect(tracker.hasOpen(sessionId)).toBe(false)

    // Reusing a runless command: id after end mints a distinct lifetime token.
    tracker.observe(sessionId, [liveEdge('command:reused', { restart: true })])
    const firstToken = tracker.capture(sessionId, 'command:reused')
    expect(firstToken).toBeDefined()
    tracker.observe(sessionId, [endedEdge('command:reused')])
    expect(tracker.hasOpen(sessionId)).toBe(false)

    tracker.observe(sessionId, [liveEdge('command:reused', { restart: true })])
    const secondToken = tracker.capture(sessionId, 'command:reused')
    expect(secondToken).toBeDefined()
    expect(secondToken).not.toBe(firstToken)
    expect(tracker.matches(sessionId, 'command:reused', firstToken)).toBe(false)
  })
})
