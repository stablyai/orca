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
  it.each([
    { retry: 'reported failure', corrects: false },
    { retry: 'also stalled', corrects: true },
    { retry: 'never started', corrects: true }
  ])('late success of a stalled Dispatch whose retry $retry', async ({ retry, corrects }) => {
    const { db, runtime, ctx } = harness.setup()
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
    const workerPaneKey = 'tab_w1:11111111-1111-1111-8111-111111111111'
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === WORKER ? workerPaneKey : harness.coordinatorPaneKey
    )
    const parent = db.createTask({ spec: 'parent' })
    const child = db.createTask({ spec: 'child', deps: [parent.id] })
    const start = (handle: string, paneKey: string, retryOf?: string) => {
      const { dispatch } = db.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: Number.MAX_SAFE_INTEGER,
        taskId: parent.id,
        retryOf,
        startOptions: {}
      })
      db.prepareStartingWorkerAuthority({
        dispatchId: dispatch.id,
        handle,
        paneKey,
        processIncarnation: `runtime_test:${handle}:1`,
        worktreeId: 'repo::worker',
        effects: [],
        setupState: 'not_applicable',
        terminalOwnership: 'created'
      })
      return dispatch.id
    }
    const first = start(WORKER, workerPaneKey)
    db.failWorkerStart(first, 'dispatch_input', AGENT_PROMPT_STALLED_ERROR)
    const second = start('term_retry', 'tab_w2:22222222-2222-4222-9222-222222222222', first)
    if (retry === 'reported failure') {
      db.markWorkerDispatchReady(second)
      db.settleWorkerReport({
        taskId: parent.id,
        dispatchId: second,
        outcome: 'failed',
        result: 'retry result'
      })
      expect(
        db.settleWorkerReport({
          taskId: parent.id,
          dispatchId: first,
          outcome: 'succeeded',
          result: 'late'
        })
      ).toMatchObject({ action: 'rejected' })
    } else {
      const stalled = retry === 'also stalled'
      db.failWorkerStart(
        second,
        stalled ? 'dispatch_input' : 'agent_readiness',
        stalled ? AGENT_PROMPT_STALLED_ERROR : 'timed out'
      )
    }

    await harness.call(
      'orchestration.send',
      {
        from: WORKER,
        subject: 'late done',
        type: 'worker_done',
        payload: JSON.stringify({ taskId: parent.id, dispatchId: first, outcome: 'succeeded' })
      },
      ctx
    )

    expect(
      db.db.prepare("SELECT type FROM messages WHERE subject = 'late done'").get()
    ).toMatchObject({ type: corrects ? 'worker_done' : 'status' })
    expect(db.getTask(parent.id)).toMatchObject(
      corrects ? { status: 'completed' } : { status: 'failed', result: 'retry result' }
    )
    expect(db.getTask(child.id)?.status).toBe(corrects ? 'ready' : 'pending')
  })
})
