import { afterEach, expect, it } from 'vitest'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { reconcileLifecycleMessage } from '../../../../orchestration/workers/lifecycle/lifecycle-reconciliation'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { sendPointToPointMessage } from './send-point-to-point'

const harness = createOrchestrationRpcHarness()
afterEach(() => harness.cleanup())

it.each([
  ['heartbeat', 'reserved marker'],
  ['worker_done', 'reserved marker'],
  ['escalation', 'other task'],
  ['decision_gate', 'other task'],
  ['heartbeat', 'other worker']
] as const)(
  'rolls back a refused %s (%s) when its dispatch notice cannot be stored',
  (type, refusal) => {
    const { db, runtime, activeRunId } = harness.setup()
    const task = db.createTask({ spec: 'worker task' })
    const other = db.createTask({ spec: 'other task' })
    const worker = createRootDispatch(db, task.id, 'term_worker')
    const to = `run:${activeRunId}`
    const payload = JSON.stringify({
      taskId: refusal === 'other task' ? other.id : task.id,
      dispatchId:
        refusal === 'other worker' ? createRootDispatch(db, other.id, 'term_other').id : worker.id,
      outcome: 'succeeded',
      ...(refusal === 'reserved marker' && {
        _orcaLifecycleRejection: { code: 'stale_dispatch', reason: 'Quoted report' }
      })
    })
    const send = () =>
      sendPointToPointMessage({
        db,
        runtime,
        from: 'term_worker',
        to,
        dispatchId: worker.id,
        messageRunId: activeRunId,
        senderPaneKey: undefined,
        legacyCoordinatorRunId: undefined,
        resolveProcessIncarnation: () => undefined,
        revalidateLegacyCoordinator: undefined,
        recordMutationReceipt: undefined,
        markWorkerDoneMutationEffectFree: undefined,
        withSendWarnings: (receipt) => receipt,
        params: { type, subject: 'Report', body: 'Details', to, payload }
      })
    db.db.exec(`CREATE TEMP TRIGGER reject_dispatch_notice BEFORE INSERT ON messages
      WHEN NEW.from_handle = 'orca' AND NEW.type = 'status'
      BEGIN SELECT RAISE(ABORT, 'notice storage unavailable'); END`)
    expect(send).toThrow('notice storage unavailable')
    const retained = db.getAllMessagesForHandle(to)
    for (const report of retained) {
      reconcileLifecycleMessage(db, report)
    }
    expect(db.getDispatchContextById(worker.id)?.last_heartbeat_at).toBeNull()
    expect(retained).toEqual([])
    expect(db.getUnreadMessages(`dispatch:${worker.id}`)).toEqual([])
    db.db.exec('DROP TRIGGER reject_dispatch_notice')
    expect(send()).toMatchObject({ lifecycle: { action: 'rejected' } })
    expect(db.getAllMessagesForHandle(to)).toHaveLength(1)
    expect(db.getUnreadMessages(`dispatch:${worker.id}`)).toHaveLength(1)
  }
)
