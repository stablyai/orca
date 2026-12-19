import type { z } from 'zod'
import type { WorkerSettleParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-worker-settle-params'
import type { OrchestrationCoordinatorKey } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { getRemoteDispatch } from '../../../../orchestration/db/remote-owned/remote-dispatch-records'
import { getRemoteRunLink } from '../../../../orchestration/db/remote-owned/remote-run-links'
import type { RpcContext } from '../../../core'
import {
  assertCallerHandleMatchesEvidence,
  orchestrationCallerIdentity,
  resolveRunScope
} from '../runs/run-scope'
import type { OrchestrationAccessRuleInput } from './orchestration-method-access'

export type WorkerSettleGrant = {
  dispatchId: string
  taskId: string
  runId: string
  supervisor: OrchestrationCoordinatorKey
  /** The local assignment seen at authorization; absent for a remote-owned Dispatch the server rebinds against its own row. */
  expectedConsumerGeneration?: number
  expectedProcessIncarnation?: string | null
}

type SettleContext = Pick<
  RpcContext,
  | 'runtime'
  | 'orchestrationCaller'
  | 'orchestrationCompatibilityEvidence'
  | 'legacyCoordinatorRunId'
>

/** The attested caller, not a declared terminal, is bound as the Run's supervising coordinator. */
export function authorizeWorkerSettleRun(
  ctx: SettleContext,
  runId: string,
  declaredFrom: string | undefined
): OrchestrationCoordinatorKey {
  const { runtime } = ctx
  const session = ctx.orchestrationCaller
  const evidence = ctx.orchestrationCompatibilityEvidence
  if (declaredFrom) {
    assertCallerHandleMatchesEvidence(runtime, declaredFrom, evidence)
  }
  const callerHandle = session?.address ?? declaredFrom ?? evidence?.terminalHandle
  if (!callerHandle) {
    throw new OrchestrationError(
      'consumer_fenced',
      `Only the coordinator supervising Run ${runId} can settle its Dispatch. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  const paneKey = session ? undefined : runtime.getTerminalPaneKey(callerHandle)
  resolveRunScope(runtime, {
    runId,
    callerTerminalHandle: callerHandle,
    callerPaneKey: paneKey ?? undefined,
    callerSession: session,
    requireCurrentConsumer: true,
    legacyCoordinatorRunId: ctx.legacyCoordinatorRunId,
    callerEvidence: evidence
  })
  const caller = orchestrationCallerIdentity(runtime, {
    handle: callerHandle,
    session,
    paneKey
  })
  return {
    terminalHandle: caller.terminalHandle,
    paneKey: caller.paneKey,
    orcaSessionId: caller.orcaSessionId
  }
}

/** Authorizes local settlement and remote-owned home forwarding against the Dispatch's Run. */
export function workerSettleAccessRule({
  params,
  ctx
}: OrchestrationAccessRuleInput<z.infer<typeof WorkerSettleParams>>): WorkerSettleGrant {
  const db = ctx.runtime.getOrchestrationDb()
  const dispatch = db.getDispatchContextById(params.dispatch)
  if (dispatch) {
    const supervisor = authorizeWorkerSettleRun(ctx, dispatch.run_id, params.from)
    const federated = db.getFederatedDispatch(dispatch.id)
    if (federated) {
      throw new OrchestrationError(
        'unsupported_remote_dispatch',
        `Dispatch ${dispatch.id} runs on paired server ${federated.environment_name}; its legacy federated attachment cannot be settled from the home projection. Settle it on that server or stop the worker and retry it. No effects were applied.`,
        { effectsApplied: false, dispatchId: dispatch.id }
      )
    }
    return {
      dispatchId: dispatch.id,
      taskId: dispatch.task_id,
      runId: dispatch.run_id,
      supervisor,
      expectedConsumerGeneration: dispatch.consumer_generation,
      expectedProcessIncarnation: dispatch.process_incarnation
    }
  }
  const remote = getRemoteDispatch(db, params.dispatch)
  if (remote) {
    const link = getRemoteRunLink(db, remote.conversation_id)
    if (!link) {
      throw new OrchestrationError(
        'dispatch_not_found',
        `Dispatch ${params.dispatch} was not found.`
      )
    }
    return {
      dispatchId: remote.dispatch_id,
      taskId: remote.task_id,
      runId: link.run_id,
      supervisor: authorizeWorkerSettleRun(ctx, link.run_id, params.from)
    }
  }
  throw new OrchestrationError('dispatch_not_found', `Dispatch ${params.dispatch} was not found.`)
}
