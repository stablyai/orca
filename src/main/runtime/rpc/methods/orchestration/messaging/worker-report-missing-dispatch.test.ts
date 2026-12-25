import { afterEach, expect, it, vi } from 'vitest'
import { createWorkerReleaseFixture } from '../worker/release/worker-release.test-fixture'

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

it('validates an explicit dispatch: target even when payload.dispatchId names another Dispatch', async () => {
  const { db, call, activeRunId, startWorker } = createWorkerReleaseFixture()
  try {
    const { dispatchId } = await startWorker()
    const payload = JSON.stringify({ dispatchId })
    const makeDispatch = (runId: string, assigneeHandle: string) =>
      db.dispatches.createDispatchContext({
        taskId: db.tasks.createTask({ spec: `${assigneeHandle} task`, runId }).id,
        assigneeHandle,
        creator: { kind: 'system' },
        maxDepth: 5
      })
    const sameRunPeer = makeDispatch(activeRunId, 'term_peer_same')
    const otherRun = db.runs.createRun({
      objective: 'Other Run',
      coordinatorHandle: 'term_other_coord',
      coordinatorPaneKey: 'tab_other:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    })
    const otherRunDispatch = makeDispatch(otherRun.id, 'term_peer_other')
    const send = (to: string, bodyPayload = payload) =>
      call('orchestration.send', {
        from: 'term_coord',
        to,
        subject: 'ping',
        body: 'hello',
        payload: bodyPayload
      })

    await expect(send('dispatch:ctx_missing_target')).rejects.toMatchObject({
      code: 'dispatch_not_found',
      message: expect.stringContaining('ctx_missing_target')
    })
    expect(db.inbox.getAllMessagesForHandle('dispatch:ctx_missing_target')).toEqual([])

    await expect(send(`dispatch:${otherRunDispatch.id}`)).rejects.toMatchObject({
      code: 'dispatch_run_mismatch',
      message: expect.stringContaining(otherRunDispatch.id)
    })
    expect(db.inbox.getAllMessagesForHandle(`dispatch:${otherRunDispatch.id}`)).toEqual([])

    await expect(
      send(`dispatch:${sameRunPeer.id}`, JSON.stringify({ dispatchId: 'ctx_missing_payload' }))
    ).rejects.toMatchObject({
      code: 'dispatch_not_found',
      message: expect.stringContaining('ctx_missing_payload')
    })
    expect(db.inbox.getAllMessagesForHandle(`dispatch:${sameRunPeer.id}`)).toEqual([])

    await expect(send(`dispatch:${sameRunPeer.id}`)).resolves.toMatchObject({
      message: { to_handle: `dispatch:${sameRunPeer.id}`, run_id: activeRunId }
    })
    expect(db.inbox.getAllMessagesForHandle(`dispatch:${sameRunPeer.id}`)).toHaveLength(1)
  } finally {
    db.close()
  }
})
