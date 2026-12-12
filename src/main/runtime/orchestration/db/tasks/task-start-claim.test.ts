import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'

let db: OrchestrationDb
beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})
afterEach(() => {
  db.close()
})

function startWorker(taskId: string, retryOf?: string): string {
  return db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId,
    ...(retryOf ? { retryOf } : {}),
    startOptions: { agent: 'codex' }
  }).dispatch.id
}

function reportWorker(taskId: string, dispatchId: string, outcome: 'succeeded' | 'failed'): void {
  db.prepareStartingWorkerAuthority({
    dispatchId,
    handle: `term_${dispatchId}`,
    paneKey: `tab_${dispatchId}:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa`,
    processIncarnation: 'worker:1',
    worktreeId: 'repo::worker',
    effects: [],
    setupState: 'not_applicable',
    terminalOwnership: 'created'
  })
  db.markWorkerDispatchReady(dispatchId)
  db.settleWorkerReport({ taskId, dispatchId, outcome, result: outcome })
}

describe('claimTaskForStart retry refusals', () => {
  it('names a succeeded prior worker and points rework to the worker', () => {
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'reviewed work' })
    const prior = startWorker(task.id)
    reportWorker(task.id, prior, 'succeeded')
    db.updateTaskStatus(task.id, 'failed', 'review rejected the result')

    expect(() => startWorker(task.id, prior)).toThrowError(
      expect.objectContaining({
        code: 'task_not_startable',
        data: expect.objectContaining({
          retryOf: prior,
          failedCondition: 'prior_not_settled',
          priorWorkerState: 'succeeded',
          nextSteps: [expect.stringContaining(`send --to dispatch:${prior} `)]
        })
      })
    )
  })

  it('names the latest attempt when --retry-of names an older one', () => {
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'flaky work' })
    const first = startWorker(task.id)
    reportWorker(task.id, first, 'failed')
    const second = startWorker(task.id, first)
    reportWorker(task.id, second, 'failed')

    expect(() => startWorker(task.id, first)).toThrowError(
      expect.objectContaining({
        code: 'task_not_startable',
        data: expect.objectContaining({
          failedCondition: 'not_latest_dispatch',
          latestDispatchId: second,
          nextSteps: [expect.stringContaining(`--retry-of ${second}`)]
        })
      })
    )
    expect(() => startWorker(task.id, second)).not.toThrow()
  })
})
