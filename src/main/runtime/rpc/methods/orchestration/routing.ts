import type { OrchestrationCheckResult } from '#shared/orchestration/mailbox/orchestration-check-output'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationPartyIdentity as OrchestrationCallerIdentity } from '#shared/orchestration/mailbox/orchestration-party-identity'
import {
  type MessageType,
  type DispatchContextRow,
  type RunRow,
  MESSAGE_TYPES
} from '../../../orchestration/db/orchestration-records'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import '../../../orchestration/db/orchestration-db'
import { LEGACY_CONTRACT_VERSION } from '../../../orchestration/db/contract-constants'
import { isDispatchMutationMessageType } from '#shared/rpc-contract/orchestration/orchestration-params'
import { parseMessageTaskId } from './messaging/message-payload'
import { federatedMessageNamesOnlyHome } from '../../../orchestration/workers/reports/dispatch-report-mailbox'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'

export function parseMessageTypes(rawTypes: string | undefined): MessageType[] | undefined {
  const types = rawTypes
    ?.split(',')
    .map((type) => type.trim())
    .filter(Boolean) as MessageType[] | undefined
  const invalidTypes = types?.filter((type) => !MESSAGE_TYPES.includes(type))
  if (invalidTypes && invalidTypes.length > 0) {
    throw new OrchestrationError(
      'invalid_argument',
      `Invalid --types: ${invalidTypes.join(',')}. Valid types: ${MESSAGE_TYPES.join(', ')}`
    )
  }
  return types && types.length > 0 ? types : undefined
}

export type MessageRouting = {
  run: RunRow | undefined
  dispatchId: string | undefined
  dispatch: DispatchContextRow | undefined
}

type MessageRunRequest = {
  /** The sender as Run binding and Dispatch identity see it. */
  sender: OrchestrationCallerIdentity
  to?: string
  runId?: string
  payload?: string
  type?: string
}

export function resolveMessageRun(
  runtime: OrcaRuntimeService,
  params: MessageRunRequest
): MessageRouting {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const payloadDispatchId = payloadNamedDispatch(params.payload)
  const addressedDispatchId = addressedDispatch(params.to)
  const dispatchId =
    addressedDispatchId === undefined ? payloadDispatchId : payloadDispatchId || addressedDispatchId
  const dispatch = dispatchId
    ? db.dispatches.getDispatchContextById(dispatchId)
    : db.dispatchLookup.getActiveDispatchForIdentity(
        params.sender.address,
        params.sender.paneKey ?? undefined
      )
  if (addressedDispatchId !== undefined && !dispatch) {
    throw new OrchestrationError(
      'dispatch_not_found',
      `Dispatch ${dispatchId ?? ''} was not found.`
    )
  }
  const run = resolveNamedOrCurrentRun(db, params, dispatch)
  // Payload/lifecycle Dispatch scopes mail; lifecycle validation checks Task/Dispatch mismatch.
  const dispatchScopesMail =
    dispatch !== undefined &&
    (payloadDispatchId !== undefined || isDispatchMutationMessageType(params.type))
  if (run && !params.to && !params.runId && !dispatchScopesMail) {
    refuseTaskOfAnotherRun(db, params, run, dispatch)
  }
  return { run, dispatchId: dispatch?.id ?? dispatchId, dispatch }
}

function payloadNamedDispatch(rawPayload: string | undefined): string | undefined {
  if (!rawPayload) {
    return undefined
  }
  try {
    const payload: unknown = JSON.parse(rawPayload)
    return payload &&
      typeof payload === 'object' &&
      !Array.isArray(payload) &&
      typeof (payload as { dispatchId?: unknown }).dispatchId === 'string'
      ? (payload as { dispatchId: string }).dispatchId
      : undefined
  } catch {
    // Lifecycle validation owns malformed payload errors; routing simply cannot derive a Dispatch.
    return undefined
  }
}

function addressedDispatch(to: string | undefined): string | undefined {
  if (!to?.startsWith('dispatch:')) {
    return undefined
  }
  const dispatchId = to.slice('dispatch:'.length)
  // Why: a blank address id must fail even when payload.dispatchId names a valid Dispatch.
  if (!dispatchId.trim()) {
    throw new OrchestrationError(
      'dispatch_not_found',
      'Dispatch address dispatch: needs a Dispatch ID. Nothing was sent.'
    )
  }
  return dispatchId
}

function addressedRun(to: string | undefined): string | undefined {
  if (!to?.startsWith('run:')) {
    return undefined
  }
  const runId = to.slice('run:'.length)
  // Why: `run:` / blank ids are truthy as addresses but falsy as ids, so they skipped run_not_found
  // and stored undeliverable unread mail under the sender's Run (#71488).
  if (!runId.trim()) {
    throw new OrchestrationError(
      'run_not_found',
      'Run address run: needs a Run ID. Nothing was sent.'
    )
  }
  return runId
}

/** The Run the message names, by flag, address or Dispatch; otherwise the one its sender coordinates. */
function resolveNamedOrCurrentRun(
  db: OrchestrationDb,
  params: MessageRunRequest,
  dispatch: DispatchContextRow | undefined
): RunRow | undefined {
  const targetRunId = addressedRun(params.to)
  for (const namedRunId of new Set([params.runId, targetRunId])) {
    if (namedRunId) {
      rejectRemotelyHomedRun(db, namedRunId)
    }
  }
  const namedRunId = params.runId ?? targetRunId ?? dispatch?.run_id
  let run = namedRunId ? db.runs.getRun(namedRunId) : undefined
  // Why: an explicit --run that does not exist must fail, not reroute into the sender's own Run.
  if (!run && !params.runId) {
    run = db.runs.getCurrentRunForCoordinator(params.sender)
  }
  if (namedRunId && (!run || run.legacy === 1)) {
    throw new OrchestrationError('run_not_found', `Run ${namedRunId} was not found.`)
  }
  if (run && targetRunId && targetRunId !== run.id) {
    throw new OrchestrationError('run_not_found', `Run ${targetRunId} was not found.`)
  }
  if (run && dispatch && dispatch.run_id !== run.id) {
    throw new OrchestrationError(
      'dispatch_run_mismatch',
      `Dispatch ${dispatch.id} belongs to Run ${dispatch.run_id}, not ${run.id}.`
    )
  }
  return run
}

/** Mail sent to an inferred Run must not name a Task of another Run. */
function refuseTaskOfAnotherRun(
  db: OrchestrationDb,
  params: MessageRunRequest,
  run: RunRow,
  dispatch: DispatchContextRow | undefined
): void {
  const taskId = parseMessageTaskId(params.payload)
  const task = taskId ? db.tasks.getTask(taskId) : undefined
  if (!task?.run_id || task.run_id === run.id) {
    return
  }
  // Nested coordinators reporting child-Run Tasks still reach their parent.
  const senderCoordinatesTaskRun =
    dispatch !== undefined &&
    db.runs.runsBoundToCoordinator(params.sender).some((bound) => bound.id === task.run_id)
  if (senderCoordinatesTaskRun) {
    return
  }
  // Offer Dispatch-bound senders only their own Run; another would fail dispatch_run_mismatch.
  const nextStep = dispatch
    ? `rerun with --run ${run.id} to send to your Dispatch ${dispatch.id}'s Run.`
    : `rerun with --run ${task.run_id} to reach the Task's Run, or --run ${run.id} to keep the inferred Run.`
  throw new OrchestrationError(
    'task_run_mismatch',
    `Task ${task.id} belongs to Run ${task.run_id}, not the inferred Run ${run.id}. Nothing was sent; ${nextStep}`
  )
}

export function legacyWorkerDeliveryContract(
  runtime: OrcaRuntimeService,
  runId: string | undefined,
  recipient: string
): 'legacy_direct' | undefined {
  if (!runId) {
    return undefined
  }
  if (!recipient.startsWith('dispatch:')) {
    return runtime.parts.orchestration
      .getOrchestrationDb()
      .legacyCandidates.resolveLegacyWorkerCandidate({ runId, terminalHandle: recipient })
      ? 'legacy_direct'
      : undefined
  }
  const dispatch = runtime.parts.orchestration
    .getOrchestrationDb()
    .dispatches.getDispatchContextById(recipient.slice('dispatch:'.length))
  return dispatch?.run_id === runId &&
    dispatch.contract_version === LEGACY_CONTRACT_VERSION &&
    (dispatch.status === 'pending' || dispatch.status === 'dispatched')
    ? 'legacy_direct'
    : undefined
}

export function interruptedAcknowledgedCheck(
  runId: string,
  acknowledged: string,
  reason: 'consumer_fenced' | 'outcome_unknown'
): OrchestrationCheckResult {
  return {
    runId,
    deliveryId: null,
    messages: [],
    count: 0,
    acknowledged,
    timedOut: false,
    cancelled: false,
    connectionLost: false,
    waitInterrupted: reason
  }
}

/** Remote Run rows are local mirrors; mail stored there reaches nobody (#32292). */
export function rejectRemotelyHomedRun(db: OrchestrationDb, runId: string): void {
  if (db.runs.getRun(runId)?.home_database === 'remote') {
    throw remoteRunHomeUnreachable(db, runId)
  }
}

export function remoteRunHomeUnreachable(db: OrchestrationDb, runId: string): OrchestrationError {
  const dispatchId = db.remoteAttachments.findRemoteAttachmentForHomeRun(runId)?.dispatch_id
  const detached = dispatchId
    ? `this terminal is no longer attached to its Dispatch ${dispatchId}`
    : 'this terminal is not attached to one of its Dispatches'
  return new OrchestrationError(
    'run_home_unreachable',
    `Run ${runId} lives on the computer that coordinates it, which isn't reachable from here: ${detached}. Nothing was sent.`
  )
}

/** A federated worker reaches only its Run home; naming that home is the same as omitting it. */
export function rejectFederatedExplicitTarget(
  params: { to?: string; run?: string },
  homeRunId: string
): void {
  if (!federatedMessageNamesOnlyHome(params, homeRunId)) {
    throw new OrchestrationError(
      'invalid_argument',
      'Federated Dispatch messages route to their Run home; omit --to and --run.'
    )
  }
}
