// Where orchestration's remote-owned routing hands to Orca Cloud delegation (DESIGN 4.4.7). The
// dispatcher calls routeRemoteCall in place of routeRemoteOwnedCall; everything else routes as before.
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RpcContext, RpcMethod, RpcRequest } from '../../runtime/rpc/core'
import { routeRemoteOwnedCall } from '../../runtime/orchestration/federation/remote-owned/remote-owned-route'
import {
  checkDeclaredOrchestrationAccess,
  type OrchestrationMethodAccessDeclaration
} from '../../runtime/rpc/methods/orchestration/access/orchestration-method-access'
import { WorkerStartParams } from '../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { OrchestrationError } from '../../runtime/orchestration/orchestration-error'
import {
  getRemoteDispatch,
  type RemoteDispatchRow
} from '../../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import { settleRemoteAttemptHere } from '../../runtime/orchestration/db/remote-owned/remote-placements'
import { exposeUtcTimestamp } from '../../runtime/orchestration/db/utc-timestamp'
import type { DelegationAttempt } from '../../../shared/cloud-bots/bot-delegation-wire'
import { activeCloudDelegationService, getCloudDelegationService } from './cloud-delegation-service'
import { getCloudDelegation, oweCloudDelegationCancel } from './cloud-delegation-records'
import { startCloudDelegation } from './cloud-delegation-start'
import { DELEGATION_PHASE_TEXT, delegationPhase } from './cloud-delegation-phase'
import {
  CLOUD_DELEGATION_ENVIRONMENT_ID,
  CLOUD_DELEGATION_SERVER_NAME,
  isCloudDelegationTarget
} from './cloud-delegation-ids'

type Routed = { handled: true; result: unknown }
type Values = Record<string, unknown>

type RemoteOwnedRouted = Awaited<ReturnType<typeof routeRemoteOwnedCall>>

/**
 * Routes a call as routeRemoteOwnedCall does, except where Orca Cloud delegation owns it: a start
 * `--on cloud` (before any saved server is looked up), and a command about a cloud Dispatch.
 */
export async function routeRemoteCall(
  runtime: OrcaRuntimeService,
  method: RpcMethod,
  request: RpcRequest,
  params: unknown,
  ctx: RpcContext
): Promise<RemoteOwnedRouted> {
  const access = method.orchestrationAccess
  if (!access || access.kind === 'localOnly' || ctx.orchestrationCaller?.kind === 'peer') {
    return routeRemoteOwnedCall(runtime, method, request, params, ctx)
  }
  const values: Values = params && typeof params === 'object' ? { ...params } : {}
  const on = access.server ? values[access.server] : undefined
  const routed =
    request.method === 'orchestration.workerStart'
      ? typeof on === 'string'
        ? await routeCloudDelegationStart(runtime, request, access, values, ctx, on)
        : undefined
      : await routeCloudDelegationSubject(runtime, request.method, access, values, ctx)
  return routed ?? routeRemoteOwnedCall(runtime, method, request, params, ctx)
}

/** `worker-start --on cloud` while delegation is on for this host's team; otherwise undefined, and `cloud` resolves as before. */
async function routeCloudDelegationStart(
  runtime: OrcaRuntimeService,
  request: RpcRequest,
  access: OrchestrationMethodAccessDeclaration,
  values: Values,
  ctx: RpcContext,
  on: string
): Promise<Routed | undefined> {
  const service = isCloudDelegationTarget(on) ? activeCloudDelegationService() : null
  if (!service) {
    return undefined
  }
  checkDeclaredOrchestrationAccess(access, values, ctx)
  return {
    handled: true,
    result: await startCloudDelegation(
      runtime,
      service,
      WorkerStartParams.parse(values),
      ctx,
      request.orchestrationRequestId
    )
  }
}

/** A command naming a cloud Dispatch: answered from this Orca's record, flag or no flag, so history and stop keep working. */
async function routeCloudDelegationSubject(
  runtime: OrcaRuntimeService,
  method: string,
  access: OrchestrationMethodAccessDeclaration,
  values: Values,
  ctx: RpcContext
): Promise<Routed | undefined> {
  const db = runtime.getOrchestrationDb()
  const record = cloudSubject(access, values, (id) => getRemoteDispatch(db, id))
  if (!record) {
    return undefined
  }
  checkDeclaredOrchestrationAccess(access, values, ctx)
  if (method === 'orchestration.workerShow') {
    return { handled: true, result: cloudWorkerShow(runtime, record) }
  }
  if (method === 'orchestration.workerStop') {
    oweCloudDelegationCancel(db, record.dispatch_id, 'Stopped from Orca.')
    settleRemoteAttemptHere(db, record.dispatch_id, 'stopped')
    getCloudDelegationService()?.kick()
    return {
      handled: true,
      result: {
        dispatchId: record.dispatch_id,
        state: 'stop_requested',
        server: CLOUD_DELEGATION_SERVER_NAME,
        next: 'Its Task is settled here, so it can be retried. This Orca tells Orca Cloud to stop the worker, and keeps asking until it does.'
      }
    }
  }
  if (method === 'orchestration.workerAbandon') {
    settleRemoteAttemptHere(db, record.dispatch_id, 'abandoned')
    return {
      handled: true,
      result: {
        dispatchId: record.dispatch_id,
        state: 'abandoned',
        alreadySettled: false,
        stale: false,
        processAction: 'none',
        warning:
          'The Task is settled here, so it can be retried. The worker keeps running in Orca Cloud; stop it with worker-stop.',
        residualResources: []
      }
    }
  }
  throw new OrchestrationError(
    'cloud_worker_unreachable',
    `Dispatch ${record.dispatch_id} runs in Orca Cloud, which takes no mail or commands once it starts. Wait for its worker_done mail, or stop it with worker-stop. No effects were applied.`,
    { effectsApplied: false, dispatchId: record.dispatch_id }
  )
}

function cloudSubject(
  access: OrchestrationMethodAccessDeclaration,
  values: Values,
  lookup: (dispatchId: string) => RemoteDispatchRow | undefined
): RemoteDispatchRow | undefined {
  for (const [field, kind] of Object.entries(access.targets)) {
    const value = values[field]
    if (typeof value !== 'string') {
      continue
    }
    const dispatchId =
      kind === 'dispatch'
        ? value
        : kind === 'party' && value.startsWith('dispatch:')
          ? value.slice('dispatch:'.length)
          : undefined
    const record = dispatchId ? lookup(dispatchId) : undefined
    if (
      record &&
      (record.peer_kind === 'cloud' || record.environment_id === CLOUD_DELEGATION_ENVIRONMENT_ID)
    ) {
      return record
    }
  }
  return undefined
}

/** worker-show for a cloud worker: this Orca's record, never a call, with the phase a person reads. */
function cloudWorkerShow(runtime: OrcaRuntimeService, record: RemoteDispatchRow) {
  const row = getCloudDelegation(runtime.getOrchestrationDb(), record.dispatch_id)
  const attempt: DelegationAttempt | null = row?.last_attempt ? JSON.parse(row.last_attempt) : null
  const phase = delegationPhase(
    attempt,
    row?.state === 'settled' || attempt?.consumedGeneration != null
  )
  const asOf = exposeUtcTimestamp(record.updated_at) ?? record.updated_at
  const waitingOn =
    row && getCloudDelegationService()?.host.account() !== row.account
      ? ` It was started under another team (${row.account}); switch back to that team to collect it.`
      : ''
  return {
    dispatch: {
      id: record.dispatch_id,
      runId: record.run_id,
      taskId: record.task_id,
      task_id: record.task_id,
      status: record.status,
      lastFailure: record.last_failure,
      followUpOf: null
    },
    worker: {
      dispatchId: record.dispatch_id,
      state: record.worker_state ?? record.status,
      stage: 'cloud_record',
      agentTerminalHandle: null,
      worktreeId: null,
      lastError: record.last_failure,
      updatedAt: asOf
    },
    projection: null,
    terminal: null,
    terminalResource: null,
    observation: {
      status: 'unverifiable' as const,
      exactWorker: false,
      reason: `${DELEGATION_PHASE_TEXT[phase]} Orca Cloud's state as of ${asOf}.${row?.last_error ? ` Last error: ${row.last_error}.` : ''}${waitingOn}`
    },
    server: {
      environmentId: CLOUD_DELEGATION_ENVIRONMENT_ID,
      name: CLOUD_DELEGATION_SERVER_NAME,
      asOf
    },
    cloud: row
      ? {
          attemptId: row.attempt_id,
          phase,
          attemptState: row.attempt_state,
          delivered: row.state === 'settled',
          ackOwed: row.consume_owed === 1,
          stopOwed: row.cancel_owed === 1,
          result: attempt?.result ?? null,
          failure: attempt?.failure ?? null
        }
      : null,
    lastReport: record.last_report,
    autoReleaseAt: null
  }
}
