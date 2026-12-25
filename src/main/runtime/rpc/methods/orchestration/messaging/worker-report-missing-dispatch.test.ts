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
