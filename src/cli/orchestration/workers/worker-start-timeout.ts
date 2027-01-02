import type { OrchestrationMutationRequestShowResult } from '#shared/orchestration/orchestration-mutation-request'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeClient } from '../../runtime/client'
import {
  isReplyLost,
  isRequestUnsent,
  rewordClientError
} from '../../runtime/connection/client-error-recovery'
import { RuntimeRpcFailureError, type RuntimeClientError } from '../../runtime/connection/types'
import {
  isLocalEnvironmentSelector,
  LOCAL_ENVIRONMENT
} from '../../hosts/local-environment-selector'
import { renderCommand } from '../recovery/orchestration-mutation-recovery'
import {
  forwardedWorkerStartServer,
  resolveOrchestrationCliExecutable
} from '../recovery/orchestration-recovery-command'
import type { WorkerStartReceipt } from '#shared/orchestration/workers/orchestration-worker-start-result'

const RECEIPT_READ_TIMEOUT_MS = 5_000

type WorkerStartClient = Pick<RuntimeClient, 'call' | 'environmentSelector' | 'isRemote'>
type CliFlags = ReadonlyMap<string, string | boolean>

type LostWorkerStart = {
  error: RuntimeClientError
  data: object
  request: string
  server: string | undefined
}

export async function reconcileWorkerStartTimeout(
  client: WorkerStartClient,
  flags: CliFlags,
  error: unknown
): Promise<RuntimeRpcSuccess<WorkerStartReceipt> | undefined> {
  const lost = lostWorkerStart(error)
  const recorded = lost && (await readWorkerStartRecord(client, flags, lost))
  if (!recorded) {
    return undefined
  }
  const { response, on } = recorded
  const { state, receipt } = response.result
  // This Orca has not recorded a start only the server reports, so it cannot be kept open or listed here yet.
  if (state === 'completed' && !on && isWorkerStartReceipt(receipt)) {
    return { ...response, result: receipt }
  }
  const dispatchId = state === 'pending' ? acceptedDispatchId(receipt) : undefined
  if (!dispatchId) {
    return undefined
  }
  throw unconfirmedLaunchError(client, flags, lost, on, dispatchId)
}

/** The start this error lost track of; undefined when nothing was sent or the error doesn't name it. */
function lostWorkerStart(error: unknown): LostWorkerStart | undefined {
  // Forwarded with --on: this Orca answered that it lost the server, which may still be starting the worker.
  const serverLost =
    error instanceof RuntimeRpcFailureError && error.code === 'remote_runtime_unavailable'
  if (!(isReplyLost(error) || serverLost) || isRequestUnsent(error)) {
    return undefined
  }
  const data = error.data
  if (
    !data ||
    typeof data !== 'object' ||
    !('orchestrationRequestId' in data) ||
    typeof data.orchestrationRequestId !== 'string' ||
    !data.orchestrationRequestId ||
    ('startSent' in data && data.startSent === false)
  ) {
    return undefined
  }
  const server = 'server' in data && typeof data.server === 'string' ? data.server : undefined
  return { error, data, request: data.orchestrationRequestId, server }
}

/** What was recorded about the start, and the server (`on`) it was read from, if not this Orca. */
async function readWorkerStartRecord(
  client: WorkerStartClient,
  flags: CliFlags,
  { request, server }: LostWorkerStart
): Promise<
  | {
      response: RuntimeRpcSuccess<OrchestrationMutationRequestShowResult>
      on: string | undefined
    }
  | undefined
> {
  const showRequest = (on: string | undefined) =>
    client
      .call(
        'orchestration.requestShow',
        { request, ...(on ? { on } : {}) },
        { timeoutMs: RECEIPT_READ_TIMEOUT_MS }
      )
      .catch(() => undefined)
  let on = server
  let response = await showRequest(on)
  const forwardedTo =
    !on && response?.result.state === 'absent' ? forwardedWorkerStartServer(flags) : undefined
  if (forwardedTo) {
    on = forwardedTo
    response = await showRequest(on)
  }
  const record = response?.result
  if (!response || record?.requestId !== request || record.method !== 'orchestration.workerStart') {
    return undefined
  }
  return { response, on }
}

/** The lost error, reworded to say the worker was accepted and how to check on its launch. */
function unconfirmedLaunchError(
  client: WorkerStartClient,
  flags: CliFlags,
  { error, data, request }: LostWorkerStart,
  on: string | undefined,
  dispatchId: string
): RuntimeClientError {
  // An --on start ran on the caller's Orca; an ambient ORCA_ENVIRONMENT must not reroute its query.
  const target = flags.has('on')
    ? ['--environment', 'local']
    : client.environmentSelector
      ? ['--environment', client.environmentSelector]
      : !on && isLocalEnvironmentSelector(flags.get('environment'))
        ? ['--environment', LOCAL_ENVIRONMENT]
        : []
  const queryCommand = [
    resolveOrchestrationCliExecutable(),
    'orchestration',
    ...(on
      ? ['request-show', '--request', request, '--on', on]
      : ['worker-show', '--dispatch', dispatchId]),
    ...target,
    '--json'
  ]
  const connection = client.isRemote && !client.environmentSelector ? ' using the same pairing' : ''
  const step = `Run ${renderCommand(queryCommand)}${connection} to check this worker's launch.`
  const message = `Orca accepted worker ${dispatchId}. Its launch outcome is still unconfirmed. ${step}`
  const originalRecovery = 'recovery' in data ? data.recovery : undefined
  return rewordClientError(error, message, {
    ...data,
    dispatchId,
    recovery: {
      ...(originalRecovery && typeof originalRecovery === 'object' ? originalRecovery : {}),
      orchestrationRequestId: request,
      dispatchId,
      disposition: 'in_progress',
      workerDeathInferred: false,
      queryCommand
    },
    nextSteps: [step]
  })
}

function acceptedDispatchId(receipt: unknown): string | undefined {
  if (!receipt || typeof receipt !== 'object' || !('accepted' in receipt)) {
    return undefined
  }
  const accepted = receipt.accepted
  return accepted &&
    typeof accepted === 'object' &&
    'dispatchId' in accepted &&
    typeof accepted.dispatchId === 'string'
    ? accepted.dispatchId
    : undefined
}

function isWorkerStartReceipt(value: unknown): value is WorkerStartReceipt {
  return (
    value !== null &&
    typeof value === 'object' &&
    'dispatchId' in value &&
    typeof value.dispatchId === 'string' &&
    'taskId' in value &&
    typeof value.taskId === 'string' &&
    'state' in value &&
    typeof value.state === 'string' &&
    (!('effects' in value) || value.effects == null || Array.isArray(value.effects)) &&
    (!('residualResources' in value) ||
      value.residualResources == null ||
      Array.isArray(value.residualResources)) &&
    (!('nextCommands' in value) ||
      value.nextCommands === undefined ||
      (Array.isArray(value.nextCommands) &&
        value.nextCommands.every((command) => typeof command === 'string')))
  )
}
