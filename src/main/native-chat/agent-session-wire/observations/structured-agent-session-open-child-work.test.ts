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

  it('caps closed run-bearing history and previous runs while preserving open handles', () => {
    const tracker = new StructuredAgentSessionOpenChildWork()
    const sessionId = 'session-1'

    tracker.observe(sessionId, [liveEdge('stay-open', { runId: 'open-1' })])
    const openToken = tracker.capture(sessionId, 'stay-open')
    expect(openToken).toBeDefined()

    for (let index = 0; index < 1100; index += 1) {
      const id = `task_${index}`
      tracker.observe(sessionId, [
        liveEdge(id, { runId: `run_${index}` }),
        endedEdge(id, `run_${index}`)
      ])
    }

    // Open handles are never evicted by closed-history churn.
    expect(tracker.matches(sessionId, 'stay-open', openToken)).toBe(true)

    // Recent closed run remains fenced against stale live updates.
    tracker.observe(sessionId, [liveEdge('task_1099', { runId: 'run_1099' })])
    expect([...(tracker.handles(sessionId) ?? [])]).toEqual(['stay-open'])

    // Oldest closed run beyond the 1,024 cap was evicted.
    tracker.observe(sessionId, [liveEdge('task_0', { runId: 'run_0' })])
    expect([...(tracker.handles(sessionId) ?? [])]).toEqual(['stay-open', 'task_0'])

    // Per-child previous-run history is also capped at 256 while keeping recent runs fenced.
    for (let run = 0; run < 300; run += 1) {
      tracker.observe(sessionId, [liveEdge('reused-runs', { runId: `gen_${run}` })])
    }
    const currentToken = tracker.capture(sessionId, 'reused-runs')
    tracker.observe(sessionId, [liveEdge('reused-runs', { runId: 'gen_298' })])
    expect(tracker.matches(sessionId, 'reused-runs', currentToken)).toBe(true)

    tracker.observe(sessionId, [liveEdge('reused-runs', { runId: 'gen_0' })])
    expect(tracker.matches(sessionId, 'reused-runs', currentToken)).toBe(false)
  })

  it('distinguishes open non-agent child work from open in-process agents across lifecycle edges', () => {
    const tracker = new StructuredAgentSessionOpenChildWork()
    const sessionId = 'session-kinds'

    tracker.observe(sessionId, [liveEdge('sub-1', { runId: 'r-1' })])
    expect(tracker.hasOpen(sessionId)).toBe(true)
    expect(tracker.hasOpen(sessionId, 'non-agent')).toBe(false)

    tracker.observe(sessionId, [liveEdge('command:bash-1')])
    expect(tracker.hasOpen(sessionId, 'non-agent')).toBe(true)

    const token = tracker.capture(sessionId, 'command:bash-1')
    tracker.stopped(sessionId, 'command:bash-1', token!)
    expect(tracker.hasOpen(sessionId)).toBe(true)
    expect(tracker.hasOpen(sessionId, 'non-agent')).toBe(false)

    tracker.observe(sessionId, [liveEdge('command:bash-2', { restart: true })])
    expect(tracker.hasOpen(sessionId, 'non-agent')).toBe(true)
    tracker.observe(sessionId, [{ type: 'session-ended', observedAt: 3 }])
    expect(tracker.hasOpen(sessionId)).toBe(false)
    expect(tracker.hasOpen(sessionId, 'non-agent')).toBe(false)
  })
})
