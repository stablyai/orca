import { describe, expect, it } from 'vitest'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import { AcpIdleWork } from '../timeline/acp-idle-work'
import { ompToolIdleWork } from './omp-idle-work'

function run(
  toolCallId: string,
  details: Record<string, unknown> | undefined,
  options?: { input?: unknown; name?: string; status?: ToolCallUpdate['status'] }
) {
  const tool: AgentJournalToolCallItem = {
    kind: 'tool-call',
    callId: toolCallId,
    name: options?.name ?? 'tool',
    state: 'completed',
    input: options?.input
  }
  const update: ToolCallUpdate = {
    toolCallId,
    status: options?.status ?? 'completed',
    rawOutput: details ? { details } : {}
  }
  return ompToolIdleWork(update, tool)
}

describe('ompToolIdleWork', () => {
  it('tracks and settles hub daemons on OMP 17.0.5–18.0.x', () => {
    expect(
      run('hub-start', { op: 'start', daemon: { name: 'dev', id: 'd1', state: 'running' } })
    ).toEqual({ open: ['service:dev'] })
    expect(
      run('hub-restart', { op: 'restart', daemon: { name: 'dev', id: 'd1', state: 'starting' } })
    ).toEqual({ open: ['service:dev'] })
    expect(
      run('hub-start-failed', { op: 'start', daemon: { name: 'bad', id: 'd2', state: 'failed' } })
    ).toEqual({ settled: ['service:bad'] })
    expect(
      run('hub-stop', { op: 'stop', daemon: { name: 'dev', id: 'd1', state: 'exited' } })
    ).toEqual({ settled: ['service:dev'] })
    // Hub daemon wait has no `jobs` array and settles only the daemon.
    expect(
      run('hub-wait', { op: 'wait', daemon: { name: 'dev', id: 'd1', state: 'exited' } })
    ).toEqual({ settled: ['service:dev'] })
  })

  it('tracks bash services and settles them via proc:// stop across DaemonSnapshot and UnitSnapshot', () => {
    expect(run('bash-svc', { service: { name: 'dev', state: 'running', pid: 123 } })).toEqual({
      open: ['service:dev']
    })
    // OMP 18.10–18.18 DaemonSnapshot (`name`) and OMP 19.4+ UnitSnapshot (`key`).
    expect(
      run('proc-stop-18', { proc: { action: 'stop', daemon: { name: 'dev', state: 'exited' } } })
    ).toEqual({ settled: ['service:dev'] })
    expect(
      run('proc-stop-19', { proc: { action: 'stop', daemon: { key: 'dev', state: 'exited' } } })
    ).toEqual({ settled: ['service:dev'] })
    expect(
      run('proc-stopping', { proc: { action: 'stop', daemon: { key: 'dev', state: 'stopping' } } })
    ).toBeUndefined()
  })

  it('settles cancelled jobs and standalone agents from both details.proc and 17.x hub cancel', () => {
    expect(
      run('proc-cancel', {
        proc: {
          op: 'cancel',
          jobs: [],
          cancelled: [{ id: 'job-1', status: 'cancelled' }],
          agents: [
            { id: 'ag-live', ageMs: 100, live: true },
            { id: 'ag-stale', ageMs: 500, live: false }
          ]
        }
      })
    ).toEqual({
      open: ['async:agent:ag-live'],
      settled: ['async:job:job-1', 'async:agent:job-1', 'async:agent:ag-stale']
    })
    // OMP 17.0.5 hub cancel omits `live`.
    expect(
      run('hub-cancel', {
        op: 'cancel',
        jobs: [],
        cancelled: [{ id: 'job-2', status: 'already_completed' }],
        agents: [{ id: 'ag-17', ageMs: 50 }]
      })
    ).toEqual({
      open: ['async:agent:ag-17'],
      settled: ['async:job:job-2', 'async:agent:job-2']
    })
  })

  it('treats partial security scan phase as terminal, respects wait ids filter, and scopes wait clearPrefixes', () => {
    expect(run('scan-run', { operation: { operationId: 'op-1', phase: 'reviewing' } })).toEqual({
      open: ['operation:op-1']
    })
    expect(run('scan-partial', { operation: { operationId: 'op-1', phase: 'partial' } })).toEqual({
      settled: ['operation:op-1']
    })
    expect(
      run(
        'wait-filtered',
        { op: 'wait', jobs: [{ id: 'job-1', status: 'completed' }] },
        { input: { op: 'wait', ids: ['job-1'] } }
      )
    ).toEqual({ settled: ['async:job:job-1'] })
    expect(run('wait-no-input', { op: 'wait', jobs: [], agents: [] })).toBeUndefined()
    // OMP 19.x `wait` carries no `agents` array; clear `async:agent:` only when `agents` is present.
    expect(
      run('wait-19', { op: 'wait', jobs: [{ id: 'job-1', status: 'completed' }] }, { input: {} })
    ).toEqual({ clearPrefixes: ['async:job:', 'async:call:'], settled: ['async:job:job-1'] })
    expect(run('wait-18', { op: 'wait', jobs: [], agents: [] }, { input: {} })).toEqual({
      clearPrefixes: ['async:job:', 'async:call:', 'async:agent:']
    })
  })

  it('opens sticky agent-registry once a task spawns a subagent and ignores non-task results', () => {
    expect(run('task-sync', { results: [{ id: 'a1' }] }, { name: 'task' })).toEqual({
      open: ['agent-registry']
    })
    expect(
      run('task-prog', { progress: [{ id: 'a1' }] }, { name: 'task', status: 'in_progress' })
    ).toEqual({ open: ['agent-registry'] })
    expect(run('task-async', { async: { state: 'completed', jobId: 'j1', type: 'task' } })).toEqual(
      { open: ['agent-registry'], settled: ['async:call:task-async', 'async:job:j1'] }
    )
    expect(run('task-shape', { projectAgentsDir: null, results: [{ id: 'a1' }] })).toEqual({
      open: ['agent-registry']
    })
    expect(
      run('eval-agent', { cells: [{ statusEvents: [{ op: 'agent' }] }] }, { name: 'eval' })
    ).toEqual({ open: ['agent-registry'] })
    expect(run('eval-pool', { statusEvents: [{ op: 'workpool' }] }, { name: 'eval' })).toEqual({
      open: ['agent-registry']
    })
    expect(run('grep-1', { results: [{ path: 'a.ts' }] }, { name: 'grep' })).toBeUndefined()
  })
})

describe('AcpIdleWork', () => {
  it('wait snapshot clears only prior async keys, preserves agents without agents[], and never clears agent-registry', () => {
    const tracker = new AcpIdleWork()
    const record = (
      id: string,
      details: Record<string, unknown> | undefined,
      options?: { input?: unknown; name?: string; status?: ToolCallUpdate['status'] },
      terminal = true,
      started = false
    ) => {
      tracker.apply(id, run(id, details, options), terminal, started)
    }

    record('bash-old', { async: { state: 'running', jobId: 'job-old', type: 'bash' } })
    record('call-old', undefined, { input: { async: true } })
    record('cancel-live', { op: 'cancel', jobs: [], agents: [{ id: 'ag-1', live: true }] })
    expect(tracker.size).toBe(3)

    // Wait starts while `job-old`, `call-old`, and `ag-1` are open.
    tracker.apply('wait-1', undefined, false, true)

    // Progress on `job-old` during the wait must not refresh its open sequence.
    record(
      'bash-old',
      { async: { state: 'running', jobId: 'job-old' } },
      { status: 'in_progress' },
      false
    )
    // A new wake job starts while `wait-1` is blocked, so `wait-1`'s snapshot does not include it.
    record('bash-new', { async: { state: 'running', jobId: 'job-new', type: 'bash' } })

    // OMP 19.x `wait-1` (no `agents`) clears `job-old` + `call-old`; `job-new` and `ag-1` remain.
    record('wait-1', { op: 'wait', jobs: [{ id: 'job-old', status: 'completed' }] }, { input: {} })
    expect(tracker.size).toBe(2)

    // A later `wait` with `agents: []` clears both `job-new` and `ag-1`.
    record('wait-2', { op: 'wait', jobs: [], agents: [] }, { input: {} }, true, true)
    expect(tracker.size).toBe(0)

    // Evicting a silent wait from `callStartedAt` must not let its completion clear later jobs.
    tracker.clear()
    record('bash-pre', { async: { state: 'running', jobId: 'job-pre', type: 'bash' } })
    tracker.apply('wait-evicted', undefined, false, true)
    for (let i = 0; i < 256; i++) {
      tracker.apply(`pending-${i}`, undefined, false, true)
    }
    record('bash-post', { async: { state: 'running', jobId: 'job-post', type: 'bash' } })
    record('wait-evicted', { op: 'wait', jobs: [] }, { input: {} })
    expect(tracker.size).toBe(1)
    record('wait-fresh', { op: 'wait', jobs: [] }, { input: {} }, true, true)
    expect(tracker.size).toBe(0)

    // Sticky `agent-registry` survives even a full `wait` with `agents: []`.
    record('task-1', { results: [{ id: 'a1' }] }, { name: 'task' })
    record('wait-3', { op: 'wait', jobs: [], agents: [] }, { input: {} }, true, true)
    expect(tracker.size).toBe(1)
  })
})
