import { WorkerMoveCancelParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-move-params'
import { defineOrchestrationMethod } from '../../access/orchestration-method-access'
import { requireMoveCallerCoordinates } from './worker-move-caller'
import { refuseWhenWorkerFleetOff } from '../../../../../orchestration/federation/worker-fleet-switch'

export const ORCHESTRATION_WORKER_MOVE_CANCEL_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.workerMoveCancel',
    // The queue lives on the coordinator, like the move.
    access: { kind: 'localOnly', caller: 'from', targets: { dispatch: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerMoveCancelParams,
    handler: async (params, ctx) => {
      const { runtime } = ctx
      refuseWhenWorkerFleetOff(runtime, 'Cancelling a queued move')
      requireMoveCallerCoordinates(ctx, params.dispatch, params.from)
      const { cancelQueuedMove } =
        await import('../../../../../orchestration/fleet-dashboard/queued-moves/queued-move-queue')
      return cancelQueuedMove(runtime, params.dispatch)
    }
  })
]
