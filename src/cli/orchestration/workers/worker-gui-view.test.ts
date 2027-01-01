import { describe, expect, it } from 'vitest'
import { formatAgentFieldsText } from '../agent-view'
import { WORKER_LIST_VIEW, WORKER_SHOW_VIEW } from './worker-agent-views'
import type {
  WorkerListResult,
  WorkerShowResult
} from '#shared/orchestration/workers/orchestration-worker-view-results'

function show(gui: Pick<WorkerShowResult, 'guiLabel' | 'guiTarget'>): WorkerShowResult {
  return {
    dispatch: { id: 'ctx_1', taskId: 'task_1', status: 'working' },
    worker: { state: 'working', stage: 'running', agentTerminalHandle: 'term_1' },
    terminalResource: { releaseState: 'not_requested', terminalHandle: 'term_1' },
    ...gui
  }
}

function listOf(row: Partial<WorkerListResult['workers'][number]>): WorkerListResult {
  return {
    workers: [
      {
        dispatchId: 'ctx_1',
        taskId: 'task_1',
        runId: 'run_1',
        workerState: 'working',
        dispatchStatus: 'running',
        agentTerminalHandle: 'term_1',
        terminalState: 'held',
        ...row
      }
    ],
    counts: { working: 1 }
  }
}

describe('worker-show GUI label fields', () => {
  it('answers explicit none when this Orca has no live GUI name (older runtime, closed or paired tab)', () => {
    const fields = WORKER_SHOW_VIEW.fields(show({}))
    expect(fields.guiLabel).toBeNull()
    expect(fields.guiTarget).toBeNull()
    const text = formatAgentFieldsText(fields)
    expect(text).toContain('guiLabel=none')
    expect(text).toContain('guiTarget=none')
  })

  it('shows the live tab label and the terminal the GUI opens', () => {
    const fields = WORKER_SHOW_VIEW.fields(
      show({ guiLabel: 'Fix login', guiTarget: { kind: 'terminal', handle: 'term_1' } })
    )
    expect(fields.guiLabel).toBe('Fix login')
    expect(fields.guiTarget).toEqual({ kind: 'terminal', handle: 'term_1' })
    const text = formatAgentFieldsText(fields)
    expect(text).toContain('guiLabel="Fix login"')
    expect(text).toContain('guiTarget.kind=terminal')
    expect(text).toContain('guiTarget.handle=term_1')
  })

  it('shows a chat target for a chat worker', () => {
    const fields = WORKER_SHOW_VIEW.fields(
      show({
        guiLabel: 'Billing refactor',
        guiTarget: { kind: 'chat', sessionId: 'sess_1', worktreeId: 'repo_1::/tmp/wt' }
      })
    )
    const text = formatAgentFieldsText(fields)
    expect(text).toContain('guiTarget.kind=chat')
    expect(text).toContain('guiTarget.sessionId=sess_1')
  })
})

describe('worker-list GUI label fields', () => {
  it('prints an explicit none for each worker without a live GUI name', () => {
    const fields = WORKER_LIST_VIEW.fields({ ...listOf({}), scope: { source: 'all' } })
    expect(fields.workers[0]?.guiLabel).toBeNull()
    expect(fields.workers[0]?.guiTarget).toBeNull()
    const text = formatAgentFieldsText(fields)
    expect(text).toContain('guiLabel=none')
    expect(text).toContain('guiTarget=none')
  })

  it('prints the label and target each worker reports', () => {
    const fields = WORKER_LIST_VIEW.fields({
      ...listOf({
        guiLabel: 'Fix login',
        guiTarget: { kind: 'terminal', handle: 'term_1' }
      }),
      scope: { source: 'all' }
    })
    expect(fields.workers[0]?.guiLabel).toBe('Fix login')
    expect(fields.workers[0]?.guiTarget).toEqual({ kind: 'terminal', handle: 'term_1' })
    const text = formatAgentFieldsText(fields)
    expect(text).toContain('guiLabel="Fix login"')
    expect(text).toContain('guiTarget.handle=term_1')
  })
})
