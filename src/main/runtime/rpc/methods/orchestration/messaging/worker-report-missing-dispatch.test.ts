import { afterEach, expect, it, vi } from 'vitest'
import {
  createWorkerReleaseFixture,
  workerPaneKey
} from '../worker/release/worker-release.test-fixture'

afterEach(() => vi.restoreAllMocks())

it('refuses an unknown explicit completion without settling the live worker or mailing its coordinator', async () => {
  const { db, call, activeRunId, startWorker } = createWorkerReleaseFixture()
  try {
    const { taskId, dispatchId } = await startWorker()
    const inbox = `run:${activeRunId}`
    const before = db.inbox.getAllMessagesForHandle(inbox)
    const report = (id: string, type = 'worker_done') =>
      call('orchestration.send', {
        from: 'term_worker',
        type,
        subject: 'Finished',
        body: 'Completed the synthetic task',
        waitForLifecycleSettlement: true,
        payload: JSON.stringify({ taskId, dispatchId: id, outcome: 'succeeded' })
      })

    for (const type of ['worker_done', 'heartbeat']) {
      await expect(report('ctx_missing_probe', type)).rejects.toMatchObject({
        code: 'dispatch_not_found',
        message: expect.stringContaining('ctx_missing_probe'),
        data: expect.objectContaining({ effectsApplied: false })
      })
    }
    expect(db.inbox.getAllMessagesForHandle(inbox)).toEqual(before)
    expect(db.dispatches.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
    await expect(report(dispatchId)).resolves.toMatchObject({
      lifecycle: { action: 'completed', taskId, dispatchId }
    })
    expect(db.tasks.getTask(taskId)?.status).toBe('completed')
  } finally {
    db.close()
  }
})

it("delivers mail to the addressed Dispatch when its payload names the sender's own Dispatch", async () => {
  const { db, runtime, call, startWorker } = createWorkerReleaseFixture()
  vi.spyOn(runtime.parts.records, 'getLiveTerminalPaneKey').mockImplementation((handle) =>
    runtime.parts.records.getTerminalPaneKey(handle)
  )
  try {
    const worker = await startWorker()
    const startPeer = (runId: string, assigneeHandle: string) => {
      const task = db.tasks.createTask({ spec: `${assigneeHandle} task`, runId })
      const { id } = db.dispatches.createDispatchContext({
        taskId: task.id,
        assigneeHandle,
        creator: { kind: 'system' },
        maxDepth: 5
      })
      return { taskId: task.id, dispatchId: id }
    }
    const send = (from: string, own: typeof worker, to: string, type = 'status') =>
      call('orchestration.send', {
        from,
        to,
        type,
        subject: `from ${from}`,
        body: 'hello',
        payload: JSON.stringify({ ...own, outcome: 'succeeded' })
      })

    await expect(send('term_worker', worker, 'dispatch:ctx_missing')).rejects.toMatchObject({
      code: 'dispatch_not_found',
      message: 'Dispatch ctx_missing was not found.'
    })
    expect(db.inbox.getAllMessagesForHandle('dispatch:ctx_missing')).toEqual([])

    const otherRun = db.runs.createRun({
      objective: 'Other Run',
      coordinatorHandle: 'term_other_coord',
      coordinatorPaneKey: 'tab_other:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    })
    const otherPeer = startPeer(otherRun.id, 'term_other_peer')
    await send('term_worker', worker, `dispatch:${otherPeer.dispatchId}`)
    await expect(
      call('orchestration.check', { terminal: 'term_other_peer' })
    ).resolves.toMatchObject({ messages: [{ subject: 'from term_worker' }] })

    const helperRun = db.runs.createRun({
      objective: 'Helper Run',
      coordinatorHandle: 'term_worker',
      coordinatorPaneKey: workerPaneKey
    })
    const helper = startPeer(helperRun.id, 'term_helper')
    await expect(
      send('term_helper', helper, `dispatch:${worker.dispatchId}`)
    ).resolves.toMatchObject({
      message: { to_handle: `run:${helperRun.id}`, run_id: helperRun.id }
    })

    await expect(
      send('term_worker', worker, 'dispatch:ctx_missing', 'worker_done')
    ).resolves.toMatchObject({
      lifecycle: { action: 'completed', dispatchId: worker.dispatchId }
    })
  } finally {
    db.close()
  }
})
