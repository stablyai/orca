import type { OrchestrationDb } from '../orchestration-db'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { transitionLifecycleWithDb } from '../lifecycle-transition'
import { getRemotePlacement } from './remote-placement-hold'
import { refuseRemotePlacementSend } from './remote-placement-send'

/** Release only this refused send attempt; fail its new Task or restore its prior state. */
export function releaseRemotePlacement(
  db: OrchestrationDb,
  taskId: string,
  requestKey: string,
  {
    createdByStart = false,
    sendAttempt,
    conversationId
  }: { createdByStart?: boolean; sendAttempt: number; conversationId?: string }
): void {
  runLifecycleWriteTransaction(db.db, 'release_remote_placement', () => {
    const placement = getRemotePlacement(db, taskId)
    const releasable = refuseRemotePlacementSend(
      db,
      taskId,
      requestKey,
      sendAttempt,
      conversationId
    )
    if (placement?.state === 'reserved' && releasable) {
      // A refused retry leaves the attempt it retried as the Task's current one.
      if (placement.dispatch_id) {
        db.db
          .prepare(`UPDATE remote_placements SET state = 'accepted' WHERE task_id = ?`)
          .run(taskId)
      } else {
        db.db.prepare('DELETE FROM remote_placements WHERE task_id = ?').run(taskId)
      }
      const task = db.getTask(taskId)
      if (task?.status === 'dispatched') {
        const failed = createdByStart
        transitionLifecycleWithDb(db.db, {
          entity: 'task',
          id: taskId,
          from: 'dispatched',
          to: failed ? 'failed' : placement.prior_task_status,
          ...(failed ? { projection: { completed_at: new Date().toISOString() } } : {})
        })
      }
    }
  })
}
