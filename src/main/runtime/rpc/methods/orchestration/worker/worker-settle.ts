import type { z } from 'zod'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { WorkerSettleParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-worker-settle-params'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { orchestrationCallerIdentity } from '../runs/run-scope'
import type { RpcContext } from '../../../core'

export const ORCHESTRATION_WORKER_SETTLE_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.workerSettle',
    access: { kind: 'writes', caller: 'from', targets: { dispatch: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    params: WorkerSettleParams,
    handler: (params, ctx) => settleWorkerDispatch(params, ctx)
  })
]

function settleWorkerDispatch(
  params: z.infer<typeof WorkerSettleParams>,
  ctx: Pick<RpcContext, 'runtime' | 'orchestrationCaller' | 'orchestrationCompatibilityEvidence'>
) {
  const { runtime } = ctx
  const db = runtime.getOrchestrationDb()
  const dispatch = db.getDispatchContextById(params.dispatch)
  if (!dispatch) {
    throw new OrchestrationError('dispatch_not_found', `Dispatch ${params.dispatch} was not found.`)
  }
  const callerHandle =
    params.from ??
    ctx.orchestrationCaller?.address ??
    ctx.orchestrationCompatibilityEvidence?.terminalHandle
  if (!callerHandle) {
    throw new OrchestrationError(
      'consumer_fenced',
      `Only the coordinator supervising Run ${dispatch.run_id} can settle Dispatch ${params.dispatch}. No effects were applied.`,
      { effectsApplied: false, dispatchId: params.dispatch }
    )
  }
  const caller = orchestrationCallerIdentity(runtime, {
    handle: callerHandle,
    session: ctx.orchestrationCaller,
    paneKey: ctx.orchestrationCaller ? undefined : runtime.getTerminalPaneKey(callerHandle)
  })
  const settled = db.settleWorkerDispatchAsSupervisor({
    dispatchId: params.dispatch,
    outcome: params.outcome,
    result: params.result,
    supervisor: {
      terminalHandle: caller.terminalHandle,
      paneKey: caller.paneKey,
      orcaSessionId: caller.orcaSessionId
    }
  })
  return {
    dispatchId: settled.dispatchId,
    taskId: settled.taskId,
    outcome: settled.outcome,
    state: settled.outcome,
    alreadySettled: settled.alreadySettled
  }
}
