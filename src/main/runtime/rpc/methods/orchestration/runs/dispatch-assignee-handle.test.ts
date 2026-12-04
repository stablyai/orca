import { afterEach, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

const harness = createOrchestrationRpcHarness()

afterEach(() => {
  vi.restoreAllMocks()
  harness.cleanup()
})

it('keeps the task ready after an abbreviated handle so its actual assignee can escalate', async () => {
  const { db, runtime, ctx, activeRunId } = harness.setup()
  const task = db.createTask({ spec: 'Report a blocker' })
  const worker = 'term_f42a8628-8eb1-4dc6-a7cd-19a3d309671e'
  vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})

  await expect(
    harness.call('orchestration.dispatch', { task: task.id, to: 'term_f42a8628' }, ctx)
  ).rejects.toMatchObject({ code: 'invalid_argument' })
  expect(db.getDispatchContext(task.id)).toBeUndefined()
  expect(db.getTask(task.id)?.status).toBe('ready')

  await harness.call('orchestration.dispatch', { task: task.id, to: worker }, ctx)
  const dispatch = db.getDispatchContext(task.id)
  expect(dispatch?.assignee_handle).toBe(worker)
  expect(db.getWorkerDispatch(dispatch!.id)).toBeUndefined()

  await expect(
    harness.call(
      'orchestration.send',
      {
        from: worker,
        to: `run:${activeRunId}`,
        type: 'escalation',
        subject: 'Build blocked',
        payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch!.id })
      },
      ctx
    )
  ).resolves.toMatchObject({ message: { type: 'escalation', subject: 'Build blocked' } })
})
