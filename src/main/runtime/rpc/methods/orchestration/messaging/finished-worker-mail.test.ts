import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { applyConfirmedFederatedReleaseHomeProjection } from '../../../../orchestration/legacy-remote-home/federated-worker-release'
import { AGENT_PROMPT_STALLED_ERROR } from '../../../../terminal/input/agent-prompt-submission-verification'

const WORKER = 'term_worker'

describe('worker_done from a worker given a newer Dispatch', () => {
  const harness = createOrchestrationRpcHarness()
  afterEach(() => harness.cleanup())

  function setupFinishedThenOpen() {
    const { db, runtime, ctx } = harness.setup()
    vi.spyOn(runtime.parts.mail, 'notifyMessageArrived').mockImplementation(() => {})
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
    const first = db.tasks.createTask({ spec: 'first' })
    const firstDispatch = createRootDispatch(db, first.id, WORKER)
    return { db, send, first, firstDispatch }
  }

  it('refuses the finished Dispatch IDs and names the open Dispatch', async () => {
    const { db, send, first, firstDispatch } = setupFinishedThenOpen()
    await send(first.id, firstDispatch.id, 'failed')
    const next = db.tasks.createTask({ spec: 'next' })
    const open = createRootDispatch(db, next.id, WORKER)
    const messagesBefore = db.db.prepare('SELECT COUNT(*) AS n FROM messages').get()

    await expect(send(first.id, firstDispatch.id, 'succeeded')).rejects.toMatchObject({
      code: 'dispatch_inactive',
      message: expect.stringMatching(`--task-id ${next.id} --dispatch-id ${open.id}.*--type status`)
    })
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM messages').get()).toEqual(messagesBefore)
    expect(db.dispatches.getDispatchContextById(open.id)?.status).toBe('dispatched')

    await expect(send(next.id, open.id, 'succeeded')).resolves.toMatchObject({
      lifecycle: { action: 'completed' }
    })
  })
  it.each([
    { retry: 'reported failure', corrects: false },
    { retry: 'reported failure on a server, then was released', corrects: false },
    { retry: 'also stalled', corrects: true },
    { retry: 'never started', corrects: true },
    { retry: 'stalled before a third exited while starting', corrects: true },
    { retry: 'stalled before an older attempt reported failure', corrects: true }
  ])('late success of a stalled Dispatch whose retry $retry', async ({ retry, corrects }) => {
    const { db, runtime, ctx } = harness.setup()
    vi.spyOn(runtime.parts.mail, 'notifyMessageArrived').mockImplementation(() => {})
    const workerPaneKey = 'tab_w1:11111111-1111-1111-8111-111111111111'
    vi.spyOn(runtime.parts.records, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === WORKER ? workerPaneKey : harness.coordinatorPaneKey
    )
    const parent = db.tasks.createTask({ spec: 'parent' })
    const child = db.tasks.createTask({ spec: 'child', deps: [parent.id] })
    const federation = {
      environmentId: 'environment-1',
      environmentName: 'server',
      peerFingerprint: 'peer-a',
      protocolVersion: 1
    }
    const start = (handle: string, paneKey: string, retryOf?: string, onServer = false) => {
      const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: Number.MAX_SAFE_INTEGER,
        taskId: parent.id,
        retryOf,
        startOptions: {},
        federation: onServer ? federation : undefined
      })
      if (onServer) {
        return dispatch.id
      }
      db.workerAuthority.prepareStartingWorkerAuthority({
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
    const older =
      retry === 'stalled before an older attempt reported failure'
        ? start('term_older', 'tab_w0:44444444-4444-4444-8444-444444444444')
        : undefined
    if (older) {
      db.workerDispatches.failWorkerStart(older, 'dispatch_input', AGENT_PROMPT_STALLED_ERROR)
    }
    const first = start(WORKER, workerPaneKey, older)
    db.workerDispatches.failWorkerStart(first, 'dispatch_input', AGENT_PROMPT_STALLED_ERROR)
    const released = retry === 'reported failure on a server, then was released'
    const second = start(
      'term_retry',
      'tab_w2:22222222-2222-4222-9222-222222222222',
      first,
      released
    )
    if (!corrects) {
      db.workerDispatches.markWorkerDispatchReady(second)
      db.workerReports.settleWorkerReport({
        taskId: parent.id,
        dispatchId: second,
        outcome: 'failed',
        result: 'retry result'
      })
      if (released) {
        applyConfirmedFederatedReleaseHomeProjection(db, second)
      }
      expect(
        db.workerReports.settleWorkerReport({
          taskId: parent.id,
          dispatchId: first,
          outcome: 'succeeded',
          result: 'late'
        })
      ).toMatchObject({ action: 'rejected' })
    } else {
      const stalled = retry !== 'never started'
      db.workerDispatches.failWorkerStart(
        second,
        stalled ? 'dispatch_input' : 'agent_readiness',
        stalled ? AGENT_PROMPT_STALLED_ERROR : 'timed out'
      )
      if (retry === 'stalled before a third exited while starting') {
        const third = start('term_third', 'tab_w3:33333333-3333-4333-8333-333333333333', second)
        db.dispatchCompletion.failDispatch(third, 'exited', { workerProcessExited: true })
      }
      if (older) {
        db.workerReports.settleWorkerReport({
          taskId: parent.id,
          dispatchId: older,
          outcome: 'failed',
          result: 'older result'
        })
      }
    }
    expect(db.tasks.getTask(parent.id)?.status).toBe('failed')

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
    expect(db.tasks.getTask(parent.id)).toMatchObject(
      corrects ? { status: 'completed' } : { status: 'failed', result: 'retry result' }
    )
    expect(db.tasks.getTask(child.id)?.status).toBe(corrects ? 'ready' : 'pending')
  })
})
