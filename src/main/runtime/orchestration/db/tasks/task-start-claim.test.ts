import { afterEach, beforeEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { recordRemoteDispatchState } from '../remote-owned/remote-dispatch-records'
import { recordRemoteStart, reserveRemotePlacement } from '../remote-owned/remote-placements'
import { openRemoteRunLink } from '../remote-owned/remote-run-links'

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

it('names an attempt that ran on a paired server', () => {
  const { id: taskId } = db.createTask({ runId: 'run_legacy_local', spec: 'remote work' })
  const link = openRemoteRunLink(db, 'run_legacy_local', {
    environmentId: 'env_server',
    name: 'Server',
    peerFingerprint: 'fp_server',
    homePeerFingerprint: 'fp_home',
    pairingRevision: 1
  })
  const attempt = { taskId, requestKey: 'key-1' }
  reserveRemotePlacement(db, { ...attempt, link, creator: { kind: 'system' } })
  const started = {
    ...attempt,
    conversationId: link.conversation_id,
    dispatchId: 'ctx_remote'
  }
  recordRemoteStart(db, started)
  recordRemoteDispatchState(db, 'ctx_remote', {
    status: 'dispatched',
    worker_state: 'running',
    last_failure: null,
    agent: null
  })
  expect(() => startWorker(taskId, 'ctx_remote')).toThrow(
    'cannot retry from Dispatch ctx_remote: its worker is running. Wait for its worker_done or end it with orca orchestration worker-stop --dispatch ctx_remote, then retry.'
  )

  recordRemoteStart(db, { ...started, failure: 'boom' })
  const local = startWorker(taskId, 'ctx_remote')
  expect(() => startWorker(taskId, 'ctx_remote')).toThrow(
    `Dispatch ${local} is the Task's latest attempt. Retry with --retry-of ${local}`
  )
})
