import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { AGENT_PROMPT_STALLED_ERROR } from '../../../../terminal/input/agent-prompt-submission-verification'

const WORKER = 'term_worker'

describe('worker_done from a worker given a newer Dispatch', () => {
  const harness = createOrchestrationRpcHarness()
  afterEach(() => harness.cleanup())

  function setupFinishedThenOpen() {
    const { db, runtime, ctx } = harness.setup()
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
    const send = (taskId: string, dispatchId: string, outcome: string) =>
      harness.call(
        'orchestration.send',
        {
          from: WORKER,
          subject: 'done',
          type: 'worker_done',
          payload: JSON.stringify({ taskId, dispatchId, outcome })
        },
        ctx
      )
    const first = db.createTask({ spec: 'first' })
    const firstDispatch = createRootDispatch(db, first.id, WORKER)
    return { db, send, first, firstDispatch }
  }

  it('refuses the finished Dispatch IDs and names the open Dispatch', async () => {
    const { db, send, first, firstDispatch } = setupFinishedThenOpen()
    await send(first.id, firstDispatch.id, 'failed')
    const next = db.createTask({ spec: 'next' })
    const open = createRootDispatch(db, next.id, WORKER)
    const messagesBefore = db.db.prepare('SELECT COUNT(*) AS n FROM messages').get()

    await expect(send(first.id, firstDispatch.id, 'succeeded')).rejects.toMatchObject({
      code: 'dispatch_inactive',
      message: expect.stringMatching(`--task-id ${next.id} --dispatch-id ${open.id}.*--type status`)
    })
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM messages').get()).toEqual(messagesBefore)
    expect(db.getDispatchContextById(open.id)?.status).toBe('dispatched')

    await expect(send(next.id, open.id, 'succeeded')).resolves.toMatchObject({
      lifecycle: { action: 'completed' }
    })
  })

  it('downgrades worker_done from a superseded agent_prompt_stalled Dispatch to status mail after retry failure', async () => {
    const workerPaneKey = 'tab_w1:11111111-1111-1111-8111-111111111111'
    const { db, runtime, ctx } = harness.setup()
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord'
        ? harness.coordinatorPaneKey
        : handle === WORKER
          ? workerPaneKey
          : null
    )
    const parent = db.createTask({ spec: 'parent' })
    const child = db.createTask({ spec: 'child', deps: [parent.id] })
    const first = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: parent.id,
      startOptions: {}
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: first.dispatch.id,
      handle: WORKER,
      paneKey: workerPaneKey,
      processIncarnation: `runtime_test:${WORKER}:1`,
      worktreeId: 'repo::worker-1',
      effects: [],
      setupState: 'not_applicable',
      terminalOwnership: 'created'
    })
    db.failWorkerStart(first.dispatch.id, 'prompt_submission', AGENT_PROMPT_STALLED_ERROR)

    const retry = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: parent.id,
      retryOf: first.dispatch.id,
      startOptions: {}
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: retry.dispatch.id,
      handle: 'term_worker_2',
      paneKey: 'tab_w2:22222222-2222-4222-9222-222222222222',
      processIncarnation: 'worker:2',
      worktreeId: 'repo::worker-2',
      effects: [],
      setupState: 'not_applicable',
      terminalOwnership: 'created'
    })
    db.markWorkerDispatchReady(retry.dispatch.id)
    db.settleWorkerReport({
      taskId: parent.id,
      dispatchId: retry.dispatch.id,
      outcome: 'failed',
      result: 'authoritative retry failure'
    })

    const receipt = await harness.call(
      'orchestration.send',
      {
        from: WORKER,
        to: `dispatch:${first.dispatch.id}`,
        subject: 'stale done',
        type: 'worker_done',
        payload: JSON.stringify({
          taskId: parent.id,
          dispatchId: first.dispatch.id,
          outcome: 'succeeded'
        })
      },
      ctx
    )

    expect(receipt).toMatchObject({ lifecycle: { action: 'settled', outcome: 'failed' } })
    expect(
      db.db
        .prepare(
          "SELECT type, subject FROM messages WHERE from_handle = ? AND subject = 'stale done'"
        )
        .get(WORKER)
    ).toEqual({ type: 'status', subject: 'stale done' })
    expect(db.getTask(parent.id)).toMatchObject({
      status: 'failed',
      result: 'authoritative retry failure'
    })
    expect(db.getTask(child.id)?.status).toBe('pending')
  })
})
