import { randomUUID } from 'node:crypto'
import { createOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import {
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { DispatchCreator } from '../dispatch-depth'
import { OrchestrationDb } from '../orchestration-db'
import { projectRunTrace } from './run-trace'
import { selectRunTraceRows } from './run-trace-rows'

let db: OrchestrationDb
let runId: string

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  runId = db.createRun({ objective: 'test', coordinatorHandle: null, coordinatorPaneKey: null }).id
})
afterEach(() => db.close())

function readTrace() {
  return projectRunTrace(selectRunTraceRows(db, { runId }), runId)
}

type Start = { adoptTaskId?: string; taskId?: string; retryOf?: string; creator?: DispatchCreator }

function startWorker(
  options: Start,
  reuse?: {
    handle: string
    paneKey: string
    processIncarnation?: string
    terminalOwnership?: 'external'
  }
) {
  const { dispatch } = db.createStartingWorkerDispatch({
    taskSpec: 'test',
    taskRunId: runId,
    creator: { kind: 'system' },
    ...options,
    maxDepth: 4,
    startOptions: {}
  })
  db.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: reuse?.handle ?? `term_${dispatch.id}`,
    paneKey: reuse?.paneKey ?? `pane_${dispatch.id}`,
    processIncarnation: reuse?.processIncarnation ?? 'test',
    worktreeId: 'test',
    effects: [],
    setupState: 'not_applicable',
    terminalOwnership: reuse ? reuse.terminalOwnership : 'created'
  })
  db.markWorkerDispatchReady(dispatch.id)
  return dispatch
}

function settle(dispatch: ReturnType<typeof startWorker>) {
  db.settleWorkerReport({
    taskId: dispatch.task_id,
    dispatchId: dispatch.id,
    outcome: 'succeeded',
    result: 'test'
  })
  return dispatch
}

function finishWorker(options: Start = {}) {
  return settle(startWorker(options))
}

test('a later terminal assignment invalidates a creator link only when it can overlap', () => {
  const terminal = { handle: 'term_shared', paneKey: 'pane_shared' }
  const parent = startWorker({}, terminal)
  finishWorker({ creator: { kind: 'terminal', ...terminal } })
  settle(parent)
  const sibling = settle(startWorker({}, terminal))

  // Put the sibling after the creator, then extend the creator's claim across the sibling.
  const start = '2100-01-01T00:00:00.300Z'
  db.db
    .prepare('UPDATE dispatch_contexts SET created_at = ?1, dispatched_at = ?1 WHERE id = ?2')
    .run(start, sibling.id)
  db.db
    .prepare('UPDATE worker_dispatches SET created_at = ?, updated_at = ? WHERE dispatch_id = ?')
    .run(start, '2100-01-01T00:00:00.500Z', sibling.id)
  const end = db.db.prepare(
    'UPDATE dispatch_contexts SET completed_at = ?1, capability_revoked_at = ?1 WHERE id = ?2'
  )
  end.run('2100-01-01T00:00:00.500Z', sibling.id)
  expect(readTrace().attempts[1].creator).toBe(parent.id)

  const parentEnd = '2100-01-01T00:00:00.900Z'
  end.run(parentEnd, parent.id)
  db.db
    .prepare('UPDATE worker_dispatches SET updated_at = ? WHERE dispatch_id = ?')
    .run(parentEnd, parent.id)
  const trace = readTrace()
  expect(trace.incomplete).toBe(true)
  expect(trace.attempts[1].creator).toBeNull()
})

test('a late terminal handover cannot turn a session into its own child', () => {
  const orcaSessionId = createOrcaSessionId(randomUUID)
  const terminal = () => ({
    handle: `structworker_${randomUUID()}`,
    paneKey: mintStructuredWorkerPaneKey(orcaSessionId),
    processIncarnation: structuredWorkerProcessIncarnation(orcaSessionId)
  })
  const parent = startWorker({}, terminal())
  const child = startWorker(
    { creator: { kind: 'session', orcaSessionId } },
    { ...terminal(), terminalOwnership: 'external' }
  )
  settle(parent)
  settle(child)

  const late = '2100-01-01T00:00:00.123Z'
  db.db
    .prepare(
      'UPDATE dispatch_contexts SET completed_at = ?1, capability_revoked_at = ?1 WHERE id = ?2'
    )
    .run(late, child.id)
  db.db
    .prepare('UPDATE worker_dispatches SET updated_at = ? WHERE dispatch_id = ?')
    .run(late, child.id)
  db.db
    .prepare(
      'UPDATE worker_terminal_resources SET created_at = ?1, updated_at = ?1 WHERE owner_dispatch_id = ?2'
    )
    .run(late, child.id)
  const trace = readTrace()
  expect(trace.incomplete).toBe(true)
  expect(trace.attempts[1].creator).toBeNull()
})

test('a held terminal at reset warns without hiding a new attempt on a re-adopted Task', () => {
  const { task_id: taskId } = finishWorker()
  expect(db.resetTasks()?.possiblyRunning).toBe(1)
  const dispatchId = finishWorker({ adoptTaskId: taskId }).id
  expect(readTrace()).toMatchObject({
    active: false,
    incomplete: true,
    removed: true,
    attempts: [{ taskId, dispatchId, workerState: 'succeeded' }]
  })
})

test('a failure before terminal handover keeps the next attempt linked to its Task', () => {
  const { dispatch, task } = db.createStartingWorkerDispatch({
    taskRunId: runId,
    taskSpec: 'test',
    creator: { kind: 'system' },
    maxDepth: 4,
    startOptions: {}
  })
  db.recordCreatedWorkerTerminalCustody({
    dispatchId: dispatch.id,
    handle: 'term_first',
    paneKey: 'pane_first',
    processIncarnation: 'first',
    worktreeId: 'test'
  })
  db.failWorkerStart(dispatch.id, 'agent_readiness', 'failure')
  const retry = finishWorker({ taskId: task.id, retryOf: dispatch.id })
  expect(readTrace()).toMatchObject({
    incomplete: false,
    attempts: [
      { taskId: task.id, dispatchId: dispatch.id, workerState: 'failed', retryOf: null },
      { taskId: task.id, dispatchId: retry.id, workerState: 'succeeded', retryOf: dispatch.id }
    ]
  })
})

test('a released terminal must predate delegation and stay held through revocation', () => {
  const parent = startWorker({})
  const child = settle(
    startWorker(
      {
        creator: { kind: 'terminal', handle: `term_${parent.id}`, paneKey: `pane_${parent.id}` }
      },
      { handle: 'term_child', paneKey: 'pane_child' }
    )
  )
  db.beginWorkerStop(parent.id, 'test')
  db.settleWorkerStop(parent.id)

  const delegated = '2100-01-01T00:00:00.500Z'
  const revoked = '2100-01-01T00:00:01.001Z'
  db.db
    .prepare(
      'UPDATE dispatch_contexts SET created_at = ?1, dispatched_at = ?1, completed_at = ?1, capability_revoked_at = ?1 WHERE id = ?2'
    )
    .run(delegated, child.id)
  db.db
    .prepare(
      'UPDATE dispatch_contexts SET completed_at = ?, capability_revoked_at = ? WHERE id = ?'
    )
    .run('2100-01-01 00:00:01', revoked, parent.id)
  db.db
    .prepare('UPDATE worker_dispatches SET created_at = ?1, updated_at = ?1 WHERE dispatch_id = ?2')
    .run(delegated, child.id)
  db.db
    .prepare('UPDATE worker_dispatches SET updated_at = ? WHERE dispatch_id = ?')
    .run(revoked, parent.id)
  const custody = db.db.prepare(
    `UPDATE worker_terminal_resources SET created_at = ?1, release_requested_at = ?2,
       updated_at = ?3, release_completed_at = ?3 WHERE owner_dispatch_id = ?4 AND release_state = 'released'`
  )
  const released = '2100-01-01T00:00:01.003Z'
  custody.run(delegated, revoked, released, parent.id)
  expect(readTrace().attempts[1].creator).toBe(parent.id)
  custody.run('2100-01-01T00:00:00.501Z', revoked, released, parent.id)
  expect(readTrace().attempts[1].creator).toBeNull()
  custody.run(delegated, '2100-01-01T00:00:01.000Z', released, parent.id)
  expect(readTrace().attempts[1].creator).toBeNull()
})

test('a precise dispatch time constrains Worker creation only within the recorded second', () => {
  const first = startWorker({})
  db.beginWorkerStop(first.id, 'test')
  db.settleWorkerStop(first.id)
  const retry = settle(
    startWorker(
      { taskId: first.task_id, retryOf: first.id },
      { handle: 'term_retry', paneKey: 'pane_retry' }
    )
  )
  const issued = '2100-01-01T00:00:00.600Z'
  const end = '2100-01-01T00:00:00.800Z'
  db.db
    .prepare(
      "UPDATE dispatch_contexts SET created_at = '2100-01-01 00:00:00', dispatched_at = ?1, completed_at = ?2, capability_revoked_at = ?2 WHERE id = ?3"
    )
    .run(issued, end, retry.id)
  const worker = db.db.prepare(
    'UPDATE worker_dispatches SET created_at = ?, updated_at = ? WHERE dispatch_id = ?'
  )
  worker.run(issued, end, retry.id)
  expect(readTrace().attempts[1].retryOf).toBe(first.id)
  worker.run('2100-01-01T00:00:00.599Z', end, retry.id)
  expect(readTrace).toThrow(expect.objectContaining({ code: 'run_trace_conflict' }))
  db.db
    .prepare("UPDATE dispatch_contexts SET dispatched_at = '2000-01-01 00:00:00' WHERE id = ?")
    .run(retry.id)
  expect(readTrace()).toMatchObject({
    incomplete: true,
    attempts: [{ dispatchId: first.id }, { dispatchId: retry.id, retryOf: null }]
  })
})
