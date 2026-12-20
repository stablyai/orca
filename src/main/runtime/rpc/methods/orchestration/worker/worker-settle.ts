import type { z } from 'zod'
import { WorkerSettleParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-worker-settle-params'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { workerSettleAccessRule, type WorkerSettleGrant } from '../access/worker-settle-access'
import { captureReportedWorkerResumeSession } from './follow-up/worker-resume-session-capture'
import type { RpcContext } from '../../../core'

export const ORCHESTRATION_WORKER_SETTLE_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.workerSettle',
    access: {
      kind: 'writes',
      caller: 'from',
      targets: { dispatch: 'dispatch' },
      rule: workerSettleAccessRule
    },
    permission: 'workspace',
    share: 'not-shared',
    params: WorkerSettleParams,
    handler: (params, ctx, grant) => settleWorkerDispatch(params, ctx, grant)
  })
]

function settleWorkerDispatch(
  params: z.infer<typeof WorkerSettleParams>,
  ctx: Pick<RpcContext, 'runtime'>,
  grant: WorkerSettleGrant
) {
  const { runtime } = ctx
  const db = runtime.getOrchestrationDb()
  const settled = db.settleWorkerDispatchAsSupervisor({
    dispatchId: params.dispatch,
    outcome: params.outcome,
    result: params.result,
    supervisor: grant.supervisor,
    expectedConsumerGeneration: grant.expectedConsumerGeneration,
    expectedProcessIncarnation: grant.expectedProcessIncarnation
  })
  // Verdict only: never auto-continue unread mail onto this still-open terminal. The supervisor may close it next, and the exit observer would then fail that in-place successor; marked mail waits for its explicit send.
  captureReportedWorkerResumeSession(runtime, db, settled.dispatchId)
  return {
    dispatchId: settled.dispatchId,
    taskId: settled.taskId,
    outcome: settled.outcome,
    state: settled.outcome,
    alreadySettled: settled.alreadySettled
  }
}
