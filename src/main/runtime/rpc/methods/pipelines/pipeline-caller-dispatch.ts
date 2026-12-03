import type { RpcContext } from '../../core'

async function pipelineWorkerCaller(ctx: RpcContext, workspaceId: string) {
  if (ctx.pairedDeviceId) {
    throw new Error('pipeline_local_worker_required')
  }
  // Only host-attested sessions or compatibility evidence can submit, never a declared handle.
  const caller =
    ctx.orchestrationCaller ??
    (ctx.orchestrationCompatibilityEvidence
      ? ctx.runtime.verifyOrchestrationCompatibilityCaller(ctx.orchestrationCompatibilityEvidence)
      : null)
  if (!caller) {
    throw new Error('pipeline_attested_worker_required')
  }
  const callerWorkspace =
    'workspaceId' in caller
      ? caller.workspaceId
      : (await ctx.runtime.showTerminal(caller.terminalHandle)).worktreeId
  if (callerWorkspace !== workspaceId) {
    throw new Error('pipeline_worker_workspace_mismatch')
  }
  return caller
}

export async function callerDispatch(ctx: RpcContext, workspaceId: string): Promise<string> {
  const caller = await pipelineWorkerCaller(ctx, workspaceId)
  const address = 'address' in caller ? caller.address : caller.terminalHandle
  const dispatch = ctx.runtime
    .getOrchestrationDb()
    .getActiveDispatchForIdentity(address, caller.paneKey ?? undefined)
  if (!dispatch) {
    throw new Error('pipeline_active_worker_required')
  }
  return dispatch.id
}

export async function attestedPipelineDispatch(
  ctx: RpcContext,
  workspaceId: string,
  dispatchId: string
) {
  const caller = await pipelineWorkerCaller(ctx, workspaceId)
  const db = ctx.runtime.getOrchestrationDb()
  const dispatch = db.getDispatchContextById(dispatchId)
  const address = 'address' in caller ? caller.address : caller.terminalHandle
  const active = db.getActiveDispatchForIdentity(address, caller.paneKey ?? undefined)
  if (!dispatch || (active && active.id !== dispatchId)) {
    throw new Error('pipeline_submission_denied')
  }
  const exact =
    'orcaSessionId' in caller
      ? caller.orcaSessionId !== null && caller.orcaSessionId === dispatch.assignee_orca_session_id
      : db.isDispatchProcessCurrent({
          dispatchId,
          paneKey: caller.paneKey,
          processIncarnation: caller.processIncarnation
        })
  if (!exact) {
    throw new Error('pipeline_submission_denied')
  }
  return dispatch
}
