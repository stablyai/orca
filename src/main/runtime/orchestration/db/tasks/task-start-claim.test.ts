import { afterEach, beforeEach, expect, it } from 'vitest'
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

it('names the failed --retry-of condition and its recovery', () => {
  const reviewed = db.createTask({ runId: 'run_legacy_local', spec: 'reviewed work' })
  const succeeded = startWorker(reviewed.id)
  reportWorker(reviewed.id, succeeded, 'succeeded')
  db.updateTaskStatus(reviewed.id, 'failed', 'review rejected the result')
  expect(() => startWorker(reviewed.id, succeeded)).toThrow(
    `its worker succeeded, and --retry-of only retries a failed, stopped or abandoned worker. To have it rework its result, send it a follow-up with orca orchestration send --to dispatch:${succeeded} --subject "<topic>" --body "<what to change>".`
  )

  const flaky = db.createTask({ runId: 'run_legacy_local', spec: 'flaky work' })
  const first = startWorker(flaky.id)
  reportWorker(flaky.id, first, 'failed')
  const second = startWorker(flaky.id, first)
  reportWorker(flaky.id, second, 'failed')
  expect(() => startWorker(flaky.id, first)).toThrow(
    `Dispatch ${second} is the Task's latest attempt. Retry with --retry-of ${second}`
  )
  expect(() => startWorker(flaky.id, 'dispatch_missing')).toThrow('no Dispatch has that id.')
  expect(() => startWorker(flaky.id, second)).not.toThrow()
})
