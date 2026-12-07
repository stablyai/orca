import { describe, expect, it } from 'vitest'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import { AcpIdleWork } from '../timeline/acp-idle-work'
import { ompToolIdleWork } from './omp-idle-work'

function toolCall(input?: unknown): AgentJournalToolCallItem {
  return {
    kind: 'tool-call',
    callId: 'call-1',
    name: 'tool',
    state: 'completed',
    input
  }
}

function update(
  toolCallId: string,
  rawOutput: unknown,
  status: ToolCallUpdate['status'] = 'completed'
): ToolCallUpdate {
  return { toolCallId, status, rawOutput }
}

describe('ompToolIdleWork', () => {
  it('tracks and settles hub daemons on OMP 17.0.5–18.0.x', () => {
    expect(
      ompToolIdleWork(
        update('hub-start', {
          details: { op: 'start', daemon: { name: 'dev', id: 'd1', state: 'running' } }
        }),
        toolCall({ op: 'start', name: 'dev' })
      )
    ).toEqual({ open: ['service:dev'] })

    expect(
      ompToolIdleWork(
        update('hub-restart', {
          details: { op: 'restart', daemon: { name: 'dev', id: 'd1', state: 'starting' } }
        }),
        toolCall({ op: 'restart', name: 'dev' })
      )
    ).toEqual({ open: ['service:dev'] })

    expect(
      ompToolIdleWork(
        update('hub-start-failed', {
          details: { op: 'start', daemon: { name: 'bad', id: 'd2', state: 'failed' } }
        }),
        toolCall({ op: 'start', name: 'bad' })
      )
    ).toEqual({ settled: ['service:bad'] })

    expect(
      ompToolIdleWork(
        update('hub-stop', {
          details: { op: 'stop', daemon: { name: 'dev', id: 'd1', state: 'exited' } }
        }),
        toolCall({ op: 'stop', name: 'dev' })
      )
    ).toEqual({ settled: ['service:dev'] })

    // Hub daemon wait has no `jobs` array and settles only the daemon.
    expect(
      ompToolIdleWork(
        update('hub-wait', {
          details: { op: 'wait', daemon: { name: 'dev', id: 'd1', state: 'exited' } }
        }),
        toolCall({ op: 'wait', name: 'dev' })
      )
    ).toEqual({ settled: ['service:dev'] })
  })

  it('tracks bash services and settles them via proc:// stop across DaemonSnapshot and UnitSnapshot', () => {
    expect(
      ompToolIdleWork(
        update('bash-svc', {
          details: { service: { name: 'dev', state: 'running', ready: true, pid: 123 } }
        }),
        toolCall({ command: 'pnpm dev', service: 'dev' })
      )
    ).toEqual({ open: ['service:dev'] })

    // OMP 18.10–18.18 DaemonSnapshot (`name`).
    expect(
      ompToolIdleWork(
        update('proc-stop-18', {
          details: {
            proc: { action: 'stop', daemon: { name: 'dev', id: 'd1', state: 'exited' } }
          }
        }),
        toolCall({ path: 'proc://dev/kill' })
      )
    ).toEqual({ settled: ['service:dev'] })

    // OMP 19.4+ UnitSnapshot (`key`, no `name`).
    expect(
      ompToolIdleWork(
        update('proc-stop-19', {
          details: {
            proc: { action: 'stop', daemon: { key: 'dev', id: 'u1', state: 'exited' } }
          }
        }),
        toolCall({ path: 'proc://dev/kill' })
      )
    ).toEqual({ settled: ['service:dev'] })

    // Non-terminal stop/stdin frames keep the service open.
    expect(
      ompToolIdleWork(
        update('proc-stopping', {
          details: {
            proc: { action: 'stop', daemon: { key: 'dev', id: 'u1', state: 'stopping' } }
          }
        }),
        toolCall({ path: 'proc://dev/kill' })
      )
    ).toBeUndefined()
  })

  it('settles cancelled jobs and standalone agents from both details.proc and 17.x hub cancel', () => {
    // OMP 18.10+ proc://<id>/kill
    expect(
      ompToolIdleWork(
        update('proc-cancel', {
          details: {
            proc: {
              op: 'cancel',
              jobs: [],
              cancelled: [{ id: 'job-1', status: 'cancelled' }],
              agents: [
                { id: 'ag-live', ageMs: 100, live: true },
                { id: 'ag-stale', ageMs: 500, live: false }
              ]
            }
          }
        }),
        toolCall({ path: 'proc://job-1/kill' })
      )
    ).toEqual({
      open: ['async:agent:ag-live'],
      settled: ['async:job:job-1', 'async:agent:job-1', 'async:agent:ag-stale']
    })

    // OMP 17.0.5 hub cancel (AgentActivitySnapshot omits `live`)
    expect(
      ompToolIdleWork(
        update('hub-cancel', {
          details: {
            op: 'cancel',
            jobs: [],
            cancelled: [{ id: 'job-2', status: 'already_completed' }],
            agents: [{ id: 'ag-17', ageMs: 50 }]
          }
        }),
        toolCall({ op: 'cancel', ids: ['job-2'] })
      )
    ).toEqual({
      open: ['async:agent:ag-17'],
      settled: ['async:job:job-2', 'async:agent:job-2']
    })
  })

  it('treats partial security scan phase as terminal and respects wait ids filter', () => {
    expect(
      ompToolIdleWork(
        update('scan-run', { details: { operation: { operationId: 'op-1', phase: 'reviewing' } } }),
        toolCall()
      )
    ).toEqual({ open: ['operation:op-1'] })

    expect(
      ompToolIdleWork(
        update('scan-partial', {
          details: { operation: { operationId: 'op-1', phase: 'partial' } }
        }),
        toolCall()
      )
    ).toEqual({ settled: ['operation:op-1'] })

    // 17.x `hub wait` filtered by `ids` must not clear all async work.
    expect(
      ompToolIdleWork(
        update('wait-filtered', {
          details: { op: 'wait', jobs: [{ id: 'job-1', status: 'completed' }] }
        }),
        toolCall({ op: 'wait', ids: ['job-1'] })
      )
    ).toEqual({ settled: ['async:job:job-1'] })

    // Unfiltered `wait` clears prior async work.
    expect(
      ompToolIdleWork(
        update('wait-all', {
          details: { op: 'wait', jobs: [{ id: 'job-1', status: 'completed' }] }
        }),
        toolCall({})
      )
    ).toEqual({ clearPrefix: 'async:', settled: ['async:job:job-1'] })
  })
})

describe('AcpIdleWork', () => {
  it('wait snapshot clears only async keys opened before that wait call began', () => {
    const tracker = new AcpIdleWork()

    tracker.observeCall('task-old')
    tracker.apply(
      'task-old',
      ompToolIdleWork(
        update('task-old', {
          details: {
            async: { state: 'running', jobId: 'job-old', type: 'task' },
            progress: [{ id: 'a' }, { id: 'b' }]
          }
        }),
        toolCall()
      ),
      true
    )
    expect(tracker.has('async:job:job-old')).toBe(true)
    expect(tracker.has('async:call:task-old')).toBe(true)

    // Wait starts while `job-old` is open.
    tracker.observeCall('wait-1')
    tracker.apply('wait-1', undefined, false)

    // Progress on `job-old` during the wait must not refresh its open sequence.
    tracker.apply(
      'task-old',
      ompToolIdleWork(
        update(
          'task-old',
          { details: { async: { state: 'running', jobId: 'job-old', type: 'task' } } },
          'in_progress'
        ),
        toolCall()
      ),
      false
    )

    // A new wake job starts while `wait-1` is blocked, so `wait-1`'s snapshot does not include it.
    tracker.observeCall('task-new')
    tracker.apply(
      'task-new',
      ompToolIdleWork(
        update('task-new', {
          details: { async: { state: 'running', jobId: 'job-new', type: 'task' } }
        }),
        toolCall()
      ),
      true
    )

    // `wait-1` finishes reporting only `job-old`; `job-old` and its batch call clear, `job-new` stays.
    tracker.apply(
      'wait-1',
      ompToolIdleWork(
        update('wait-1', {
          details: { op: 'wait', jobs: [{ id: 'job-old', status: 'completed' }] }
        }),
        toolCall({})
      ),
      true
    )

    expect(tracker.has('async:job:job-old')).toBe(false)
    expect(tracker.has('async:call:task-old')).toBe(false)
    expect(tracker.has('async:job:job-new')).toBe(true)
    expect(tracker.size).toBe(1)
  })
})
