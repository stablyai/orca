import { afterEach, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from './rpc-test-harness'
import { readWorkerDock } from '../../../orchestration/dock/worker-dock-read'
import { subscribeWorkerDock } from '../../../orchestration/dock/worker-dock-stream'
import { createOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'

// A cancel is `task-update --status failed --result cancelled`: only that exact result on a failed
// task takes its failure off the dock. Reports and updates go through their real RPC handlers.
const session = createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')
const party = `orca_session_id:${session}`
const WORKER_HANDLE = 'term_worker'
const WORKER_PANE = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const harness = createOrchestrationRpcHarness()
afterEach(() => {
  vi.restoreAllMocks()
  harness.cleanup()
})

async function reportedFailure(report: string) {
  const { db, runtime, ctx } = harness.setup()
  vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
    handle === 'term_coord'
      ? harness.coordinatorPaneKey
      : handle === WORKER_HANDLE
        ? WORKER_PANE
        : null
  )
  vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
  const task = db.createTask({ spec: 'Verify journal writes' })
  const start = (retryOf?: string) =>
    db.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: session },
      maxDepth: 10,
      taskId: task.id,
      retryOf,
      startOptions: { agent: 'codex' }
    }).dispatch.id
  const failed = start()
  db.prepareStartingWorkerAuthority({
    dispatchId: failed,
    handle: WORKER_HANDLE,
    paneKey: WORKER_PANE,
    processIncarnation: `runtime_test:${WORKER_HANDLE}:1`,
    worktreeId: 'repo_1::/tmp/wt',
    effects: [],
    setupState: 'not_applicable'
  })
  db.markWorkerDispatchReady(failed)
  await harness.call(
    'orchestration.send',
    {
      from: WORKER_HANDLE,
      type: 'worker_done',
      subject: report,
      body: report,
      payload: JSON.stringify({ taskId: task.id, dispatchId: failed, outcome: 'failed' })
    },
    ctx
  )
  return {
    db,
    failed,
    start,
    update: (result: string) =>
      harness.call('orchestration.taskUpdate', { id: task.id, status: 'failed', result }, ctx),
    current: () =>
      readWorkerDock(db, { party, direction: 'around', currentOnly: true }).identities.map(
        (row) => [row.dispatchId, row.state]
      )
  }
}

it('drops a failure once its task is cancelled, re-reads when it is, and keeps the outcome', async () => {
  const { db, failed, update, current } = await reportedFailure('Stopped early')
  const outcome = db.getDispatchContextById(failed)
  const emit = vi.fn<(snapshot: ReturnType<typeof readWorkerDock>) => void>()
  const unsubscribe = subscribeWorkerDock(db, party, emit, undefined, true, true)
  try {
    expect(emit.mock.lastCall?.[0].identities.map((row) => row.dispatchId)).toEqual([failed])
    await update('cancelled')
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].identities).toEqual([]))
    expect(current()).toEqual([])
    expect(outcome?.last_failure).toContain('Stopped early')
    expect(db.getDispatchContextById(failed)).toMatchObject({
      status: 'failed',
      last_failure: outcome?.last_failure
    })
  } finally {
    unsubscribe()
  }
})

it('keeps a failure whose worker only reported the word cancelled', async () => {
  const { failed, current } = await reportedFailure('cancelled')
  expect(current()).toEqual([[failed, 'failed']])
})

it('keeps a failure whose task result is any other text', async () => {
  const { failed, update, current } = await reportedFailure('Stopped early')
  expect(current()).toEqual([[failed, 'failed']])
  for (const result of ['Tests still fail', 'Cancelled', 'canceled', 'cancelled: duplicate']) {
    await update(result)
    expect(current()).toEqual([[failed, 'failed']])
  }
})

it('shows a retry that fails to start after its task was cancelled', async () => {
  const { db, failed, start, update, current } = await reportedFailure('Stopped early')
  await update('cancelled')
  const retry = start(failed)
  db.failWorkerStart(retry, 'terminal', 'Agent did not launch')
  expect(current()).toEqual([[retry, 'failed']])
})
