import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { isFederatedRelaySender } from '../../../../orchestration/workers/lifecycle/lifecycle-reconciliation'
import {
  workerReportRefusal,
  type WorkerReportRefusal
} from '../../../../orchestration/workers/reports/worker-report-admission'

type LifecycleRefusal = {
  code: 'sender_not_assignee' | 'task_dispatch_mismatch' | WorkerReportRefusal['code']
  reason: string
}

export function lifecycleRefusal(args: {
  db: OrchestrationDb
  dispatch: ReturnType<OrchestrationDb['dispatches']['getDispatchContextById']>
  from: string
  paneKey: string | undefined
  processIncarnation: string | undefined
  taskId: string | undefined
  coordinatorMutation: boolean
  workerReport: boolean
}): LifecycleRefusal | null {
  const {
    db,
    dispatch,
    from,
    paneKey,
    processIncarnation,
    taskId,
    coordinatorMutation,
    workerReport
  } = args
  if (!dispatch) {
    return coordinatorMutation
      ? {
          code: 'sender_not_assignee',
          reason:
            'No active Dispatch belongs to this message sender. Send --type status instead; `orca orchestration gate-create` only blocks a Task in a Run you coordinate.'
        }
      : null
  }
  if (workerReport && isFederatedRelaySender(db, dispatch.id, from, paneKey)) {
    return {
      code: 'sender_not_assignee',
      reason: `Only the paired server's relay can report as ${from}.`
    }
  }
  if (coordinatorMutation && taskId && taskId !== dispatch.task_id) {
    return {
      code: 'task_dispatch_mismatch',
      reason: `Task ${taskId} does not belong to Dispatch ${dispatch.id}.`
    }
  }
  const refusal = workerReportRefusal({
    dispatchId: dispatch.id,
    from,
    workerState: db.workerDispatches.getWorkerDispatch(dispatch.id)?.state,
    processCurrent:
      !dispatch.process_incarnation ||
      db.workerStops.isDispatchProcessCurrent({
        dispatchId: dispatch.id,
        paneKey: paneKey ?? null,
        processIncarnation: processIncarnation ?? null
      })
  })
  if (refusal || dispatch.process_incarnation) {
    return refusal
  }
  return !coordinatorMutation ||
    db.dispatchLookup.isDispatchMessageSender({ dispatchId: dispatch.id, handle: from, paneKey })
    ? null
    : {
        code: 'sender_not_assignee',
        reason: `Terminal ${from} does not own Dispatch ${dispatch.id}.`
      }
}
