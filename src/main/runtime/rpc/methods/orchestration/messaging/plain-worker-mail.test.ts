import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { settleFailedWorkerTurn } from '../../../../orchestration/workers/turn-stops/worker-turn-failure-settlement'

const WORKER = 'term_worker'

describe('plain mail to a worker address', () => {
  const harness = createOrchestrationRpcHarness()
  afterEach(() => harness.cleanup())

  it('returns to the address when unread at the report, and never continues the worker', async () => {
    const { db, runtime, ctx } = harness.setup()
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
    const task = db.createTask({ spec: 'work' })
    const dispatch = createRootDispatch(db, task.id, WORKER)
    const send = (params: Record<string, unknown>) =>
      harness.call('orchestration.send', params, ctx)
    const recipientOf = (subject: string) =>
      db.db.prepare('SELECT to_handle FROM messages WHERE subject = ?').get(subject)

    await send({ from: 'term_coordinator', to: WORKER, subject: 'by address' })
    // Direct mail a later `check` moves onto the Dispatch.
    db.insertMessage({
      from: 'term_coordinator',
      to: WORKER,
      subject: 'moved on check',
      runId: dispatch.run_id
    })
    db.routeUnreadDirectMessagesToDispatchMailbox(dispatch.id, dispatch.run_id, WORKER)
    expect(recipientOf('by address')).toEqual({ to_handle: `dispatch:${dispatch.id}` })

    await send({
      from: WORKER,
      subject: 'done',
      type: 'worker_done',
      payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' })
    })

    expect(recipientOf('by address')).toEqual({ to_handle: WORKER })
    expect(recipientOf('moved on check')).toEqual({ to_handle: WORKER })
    expect(db.getDispatchContextById(dispatch.id)?.follow_up_mail_at).toBeNull()
    expect(db.listTasks()).toHaveLength(1)
  })

  it('wakes the address when a failed turn settles the Dispatch', async () => {
    const { db, runtime, ctx } = harness.setup()
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
    const run = db.createRun({
      objective: 'work',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    const task = db.createTask({ spec: 'work', runId: run.id })
    const dispatch = createRootDispatch(db, task.id, WORKER)
    await harness.call(
      'orchestration.send',
      { from: 'term_coordinator', to: WORKER, subject: 'by address' },
      ctx
    )
    const woken: string[] = []

    const settled = settleFailedWorkerTurn(
      db,
      { kind: 'local', dispatch },
      {
        from: WORKER,
        turnKey: 'turn-1',
        requestError: { text: 'closed', kind: 'providerResponseFailed', facts: {} }
      },
      { notify: (handle) => woken.push(handle) }
    )

    expect(settled).toBe('settled')
    expect(woken).toContain(WORKER)
  })

  it('stays at the address when the Dispatch settled while the send waited', () => {
    const { db } = harness.setup()
    const task = db.createTask({ spec: 'work' })
    const dispatch = createRootDispatch(db, task.id, WORKER)
    db.settleWorkerReport({
      taskId: task.id,
      dispatchId: dispatch.id,
      outcome: 'succeeded',
      result: 'done'
    })

    const stored = db.insertMessage({
      from: 'term_coordinator',
      to: `dispatch:${dispatch.id}`,
      workerAddress: WORKER,
      subject: 'late',
      runId: dispatch.run_id
    })

    expect(stored.to_handle).toBe(WORKER)
  })
})
