import { afterEach, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

const harness = createOrchestrationRpcHarness()
afterEach(() => {
  harness.cleanup()
  vi.restoreAllMocks()
})

it('pins live attempt membership independently of terminal custody and newly settled Tasks', async () => {
  const { db, ctx, activeRunId } = harness.setup()
  const run = activeRunId!
  const insert = db.db.prepare('INSERT INTO tasks (id, run_id, spec, status) VALUES (?, ?, ?, ?)')
  const dispatch = db.db.prepare(
    'INSERT INTO dispatch_contexts (id, task_id, run_id, status, assignee_handle) VALUES (?, ?, ?, ?, ?)'
  )
  insert.run('task_older', run, 'older', 'dispatched')
  dispatch.run('disp_older', 'task_older', run, 'pending', null)
  insert.run('task_newer', run, 'newer', 'dispatched')
  dispatch.run('disp_newer', 'task_newer', run, 'dispatched', 'term_retained')
  for (let i = 0; i < 3609; i++) {
    insert.run(`task_done_${i}`, run, 'settled', 'completed')
    dispatch.run(`disp_done_${i}`, `task_done_${i}`, run, 'completed', null)
  }
  const list = (params: Record<string, unknown>) =>
    harness.call('orchestration.workerList', { run, ...params }, ctx)
  expect(await list({ limit: 100 })).toMatchObject({
    page: { total: 3611, hasMore: true }
  })
  expect(await list({ live: true, limit: 100 })).toMatchObject({
    live: true,
    workers: [{ dispatchId: 'disp_newer' }, { dispatchId: 'disp_older' }],
    page: { total: 2, hasMore: false, nextCursor: null },
    counts: { retained: 1 }
  })
  expect(await list({ live: true, terminalState: 'active', limit: 100 })).toMatchObject({
    live: true,
    workers: [],
    page: { total: 0, hasMore: false, nextCursor: null }
  })
  const filtered = { live: true, limit: 1 }
  const first = await list(filtered)
  expect(first).toMatchObject({
    live: true,
    workers: [{ dispatchId: 'disp_newer', terminalState: 'retained' }],
    page: { total: 2, hasMore: true },
    counts: { retained: 1 }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the worker-list result above proves the page shape.
  const cursor = (first as { page: { nextCursor: string } }).page.nextCursor
  db.taskStatus.updateTaskStatus('task_older', 'completed')
  insert.run('task_new', run, 'new', 'dispatched')
  dispatch.run('disp_new', 'task_new', run, 'dispatched', null)
  expect(await list({ ...filtered, cursor })).toMatchObject({
    live: true,
    workers: [{ dispatchId: 'disp_older', dispatchStatus: 'completed' }],
    page: { total: 2, hasMore: false, nextCursor: null },
    counts: { retained: 1 }
  })
  const otherRun = db.runs.createRun({
    objective: 'Other Run',
    coordinatorHandle: 'term_other',
    coordinatorPaneKey: 'tab_other:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  }).id
  await expect(list({ ...filtered, run: otherRun, cursor })).rejects.toMatchObject({
    code: 'invalid_argument'
  })
  await expect(list({ cursor })).rejects.toMatchObject({ code: 'invalid_argument' })
  await expect(list({ ...filtered, terminalState: 'retained', cursor })).rejects.toMatchObject({
    code: 'invalid_argument'
  })
})

it('keeps a blocked Task visible while its worker start is unconfirmed, until settlement', async () => {
  const { db, ctx, activeRunId } = harness.setup()
  const task = db.tasks.createTask({ spec: 'unknown start', runId: activeRunId! })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    taskId: task.id,
    startOptions: {},
    creator: { kind: 'system' },
    maxDepth: 4
  })
  db.workerDispatches.markWorkerStartUnknown(dispatch.id, 'dispatch_input', 'timed out')
  expect(db.tasks.getTask(task.id)?.status).toBe('blocked')
  expect(db.dispatches.getDispatchContextById(dispatch.id)?.status).toBe('pending')
  const other = db.tasks.createTask({ spec: 'blocked without a worker', runId: activeRunId! })
  db.taskStatus.updateTaskStatus(other.id, 'blocked')
  const list = () =>
    harness.call('orchestration.workerList', { run: activeRunId, live: true, limit: 100 }, ctx)
  expect(await list()).toMatchObject({
    live: true,
    workers: [{ dispatchId: dispatch.id, dispatchStatus: 'pending', workerState: 'start_unknown' }],
    page: { total: 1, hasMore: false }
  })
  expect(
    db.workerReports.settleWorkerReport({
      taskId: task.id,
      dispatchId: dispatch.id,
      outcome: 'succeeded',
      result: 'done'
    })
  ).toMatchObject({ action: 'settled' })
  expect(await list()).toMatchObject({ live: true, workers: [], page: { total: 0 } })
})
