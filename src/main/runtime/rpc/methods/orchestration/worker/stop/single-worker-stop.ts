import { stopAwaitingWorker } from './awaiting-worker-stop'
import {
  federatedUnprovenStopReceipt,
  refuseCloseOfHeldTerminal,
  settleStopAfterClose
} from './worker-stop-terminal-close'
import { stopStructuredDispatch, unknownReceipt } from './structured-worker-dispatch-stop'
import { isWorkerAwaitingAgent } from '../../../../../orchestration/db/worker-dispatch/worker-awaiting-agent-stage'
import { cancelWorkerStartWait } from '../start/readiness/worker-start-waits'
import type { WorkerStopReceipt } from '../../../../../../../shared/orchestration/workers/orchestration-worker-stop-receipt'
import { RemoteCapabilities, RemoteStopReceipt, remoteHelpers } from './worker-stop-remote-receipt'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { RpcContext } from '../../../../core'
import {
  withHermesWorkerTurn,
  type HermesWorkerTurn
} from '../../../../../orchestration/workers/lifecycle/hermes-worker-turn'
import {
  isFencedByStop,
  setWorkerStopTurnProven
} from '../../../../../orchestration/db/worker-dispatch/worker-stop-turn-proof'
import {
  ORCHESTRATION_WORKER_STOP_HELPERS_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_STOP_VERDICT_RUNTIME_CAPABILITY
} from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { inspectWorkerTerminal } from '../observation/worker-observation'
import { resolvePinnedFederatedServer } from '../../../../../orchestration/legacy-remote-home/pinned-federated-server'
import { refuseFederatedStopWhileKeptOpen } from '../worker-keep-open'
import { archiveWorkerOutputBeforeStop } from './worker-stop-archive'
import { archiveFinishedCodexWorker } from '../codex-worker-thread'
import { resolveStructuredWorkerForDispatch } from '../../structured-workers/orchestration-structured-worker-lifecycle'
import { isStructuredWorkerHandle } from '../../../../../../../shared/orchestration/workers/structured-worker-handle'
import type { WorkerStopOptions } from '../../../../../orchestration/db/worker-dispatch/worker-dispatch-stop'
import { errorMessage } from '../../../../../../../shared/errors/error-message'
import { bounceStoppedWorkerUnreadMail } from '../../../../../orchestration/workers/reports/unread-worker-mail-bounce'

type OrchestrationMutation = NonNullable<RpcContext['orchestrationMutation']>
/** A stop only forwards the request ID; Orca's own stops have no caller to name. */
export type StopMutation =
  | (Pick<OrchestrationMutation, 'requestId'> & Partial<OrchestrationMutation>)
  | undefined

/** Fence and stop exactly one Dispatch's worker, as worker-stop always has. */
export async function stopSingleWorker(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  orchestrationMutation: StopMutation,
  options: WorkerStopOptions = {}
): Promise<WorkerStopReceipt> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const federated = db.federatedDispatches.getFederatedDispatch(dispatchId)
  if (federated) {
    if (!orchestrationMutation) {
      throw new OrchestrationError(
        'invalid_argument',
        'Remote worker-stop requires a durable retry request.'
      )
    }
    await refuseFederatedStopWhileKeptOpen(runtime, federated)
    const server = await resolvePinnedFederatedServer(runtime, federated)
    const call = (method: string, params?: unknown, requestId?: string) =>
      runtime.parts.orchestration.callOrchestrationWorkerServer(
        server.environmentId,
        method,
        params,
        30_000,
        requestId ? { orchestrationRequestId: requestId } : undefined,
        { expectedEnvironmentPairingRevision: server.pairingRevision }
      )
    const begun = db.workerStops.beginWorkerStop(dispatchId, runtime.parts.host.getRuntimeId(), {
      retryUnproven: options.retryUnproven
    })
    // An older host ignores the retry and refuses those helpers, as before.
    const stopParams = { dispatchId, ...(options.retryUnproven ? { retryUnproven: true } : {}) }
    if (begun.disposition === 'already_settled') {
      // Its host may still run helpers an earlier, partial stop left; a capable host stops them.
      const settled = settledReceipt(dispatchId, begun.worker.state)
      try {
        const status = RemoteCapabilities.parse(await call('status.get'))
        if (!status.capabilities?.includes(ORCHESTRATION_WORKER_STOP_HELPERS_RUNTIME_CAPABILITY)) {
          return settled
        }
        const remote = await call(
          'orchestration.federationStop',
          stopParams,
          orchestrationMutation.requestId
        )
        return {
          ...settled,
          ...remoteHelpers(RemoteStopReceipt.parse(remote), status, server.name)
        }
      } catch (error) {
        const reason = errorMessage(error)
        return {
          ...settled,
          helperStopError: `Could not reach ${server.name} to stop helpers this worker started there: ${reason}`
        }
      }
    }
    try {
      const status = RemoteCapabilities.parse(await call('status.get'))
      if (!status.capabilities?.includes(ORCHESTRATION_WORKER_STOP_VERDICT_RUNTIME_CAPABILITY)) {
        return unknownReceipt(
          dispatchId,
          db.workerStops.markWorkerStopUnknown(
            dispatchId,
            `Connected server ${server.name} cannot prove the worker stop outcome.`
          ),
          'none'
        )
      }
      const remote = RemoteStopReceipt.parse(
        await call('orchestration.federationStop', stopParams, orchestrationMutation.requestId)
      )
      if (remote.state === 'stopped') {
        const worker = db.workerStops.reconcileFederatedWorkerStop(dispatchId)
        return {
          dispatchId,
          state: worker.state,
          alreadySettled: remote.alreadySettled,
          processAction: remote.processAction,
          close: remote.close,
          ...(remote.reason ? { reason: remote.reason } : {}),
          ...remoteHelpers(remote, status, server.name)
        }
      }
      if (remote.state === 'succeeded' || remote.state === 'failed') {
        db.workerStops.resumeFederatedWorkerForTerminalRelay(dispatchId)
        await runtime.parts.orchestration
          .syncOrchestrationFederatedDispatchAfterCurrent(dispatchId)
          .catch(() => undefined)
        return {
          dispatchId,
          state: db.workerDispatches.getWorkerDispatch(dispatchId)?.state ?? remote.state,
          alreadySettled: true,
          processAction: 'none',
          ...remoteHelpers(remote, status, server.name)
        }
      }
      return {
        ...federatedUnprovenStopReceipt(db, dispatchId, remote),
        ...remoteHelpers(remote, status, server.name)
      }
    } catch (error) {
      const reason = errorMessage(error)
      return unknownReceipt(
        dispatchId,
        db.workerStops.markWorkerStopUnknown(dispatchId, reason),
        'unknown'
      )
    }
  }

  const receipt = await stopLocalWorker(runtime, db, dispatchId, options)
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  // A stop of a chat that is still starting reports once that start ends.
  if (!receipt.alreadySettled && worker?.state !== 'stopping' && isFencedByStop(worker)) {
    bounceStoppedWorkerUnreadMail(runtime.parts.mail, db, dispatchId)
  }
  return receipt
}

async function stopLocalWorker(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string,
  options: WorkerStopOptions
): Promise<WorkerStopReceipt> {
  const awaitingAgent = isWorkerAwaitingAgent(db.workerDispatches.getWorkerDispatch(dispatchId))
  const begun = db.workerStops.beginWorkerStop(
    dispatchId,
    runtime.parts.host.getRuntimeId(),
    options
  )
  cancelWorkerStartWait(dispatchId)
  if (begun.disposition === 'already_settled') {
    return settledReceipt(dispatchId, begun.worker.state)
  }
  if (begun.disposition === 'context_only') {
    if (!begun.alreadySettled) {
      runtime.parts.mail.notifyMessageArrived(`dispatch:${dispatchId}`, 'status')
    }
    return {
      dispatchId,
      state: begun.state,
      alreadySettled: begun.alreadySettled,
      processAction: 'none' as const,
      warning: contextOnlyStopWarning(begun)
    }
  }
  const handle = begun.worker.agent_terminal_handle
  if (!handle) {
    return unknownReceipt(
      dispatchId,
      db.workerStops.markWorkerStopUnknown(
        dispatchId,
        'The Dispatch has no recorded agent terminal.'
      ),
      'unknown'
    )
  }
  if (awaitingAgent) {
    return stopAwaitingWorker(runtime, db, dispatchId, handle)
  }
  if (isStructuredWorkerHandle(handle)) {
    // Install the structured host after restart or observation/close stay unknown forever.
    await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch((error: unknown) => {
      console.warn('[orchestration] structured host install failed before stop', handle, error)
    })
  }
  const observation = await inspectWorkerTerminal(runtime, db, dispatchId)
  const liveHandle = observation.terminalHandle ?? handle
  // The host exit can settle this stop while terminal inspection is awaiting inventory.
  if (db.workerDispatches.getWorkerDispatch(dispatchId)?.state === 'stopped') {
    runtime.parts.mail.notifyMessageArrived(`dispatch:${dispatchId}`, 'status')
    return {
      dispatchId,
      state: 'stopped',
      alreadySettled: false,
      processAction: 'none'
    }
  }
  // Still attempt stop on unverifiable contact. Structured exited is also addressable: close/hide its current /clear session to prevent restart on mail.
  if (
    !observation.exact ||
    (observation.status !== 'live' &&
      observation.status !== 'unverifiable' &&
      !isStructuredWorkerHandle(handle))
  ) {
    return unknownReceipt(
      dispatchId,
      db.workerStops.markWorkerStopUnknown(
        dispatchId,
        `The recorded worker process is ${observation.status}; no terminal was closed.`
      ),
      'none'
    )
  }
  const unclosable = refuseCloseOfHeldTerminal(db, dispatchId, options.evenIfKept)
  if (unclosable) {
    return unclosable
  }
  const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
  const receipt = await withHermesWorkerTurn(runtime, observation.terminal, (turn) =>
    closeWorkerTerminal(runtime, dispatchId, liveHandle, begun.worker.created_at, turn)
  )
  archiveFinishedCodexWorker(db, resource)
  return receipt
}

async function closeWorkerTerminal(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  terminalHandle: string,
  attachedAt: string,
  turn: HermesWorkerTurn | null
): Promise<WorkerStopReceipt> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  if (turn) {
    setWorkerStopTurnProven(db, dispatchId, false)
    if (await turn.stop()) {
      setWorkerStopTurnProven(db, dispatchId, true)
    }
    // The wait is long enough for the user to keep the pane open, or for it to exit.
    const heldSince = refuseCloseOfHeldTerminal(db, dispatchId)
    if (heldSince) {
      return heldSince
    }
  }
  archiveWorkerOutputBeforeStop({
    workers: runtime.parts.workers,
    db,
    dispatchId,
    terminalHandle,
    attachedAt
  })
  const structured = resolveStructuredWorkerForDispatch(db, dispatchId)
  if (structured) {
    return stopStructuredDispatch(runtime, db, dispatchId, structured)
  }
  const closed = await runtime.parts.tabClose
    .closeTerminal(terminalHandle)
    .then((close) => ({ close }) as const)
    .catch((error: unknown) => ({ error: errorMessage(error) }) as const)
  const unproven = settleStopAfterClose(db, dispatchId, closed)
  if (unproven && db.workerDispatches.getWorkerDispatch(dispatchId)?.state !== 'abandoned') {
    return unproven
  }
  runtime.parts.mail.notifyMessageArrived(`dispatch:${dispatchId}`, 'status')
  if (unproven) {
    return unproven
  }
  return {
    dispatchId,
    state: db.workerDispatches.getWorkerDispatch(dispatchId)?.state ?? 'stopped',
    alreadySettled: false,
    processAction: 'closed_agent_terminal',
    ...('close' in closed ? { close: closed.close } : {})
  }
}

function settledReceipt(dispatchId: string, state: string): WorkerStopReceipt {
  return { dispatchId, state, alreadySettled: true, processAction: 'none' }
}

function contextOnlyStopWarning(result: {
  state: string
  alreadySettled: boolean
  releasedCurrentTask: boolean
}): string {
  if (result.alreadySettled) {
    return `Dispatch was already ${result.state}; no terminal process changed.`
  }
  return result.releasedCurrentTask
    ? 'The assignment was stopped without closing its unsupervised terminal process.'
    : 'The superseded assignment was stopped without changing the current Task or terminal process.'
}
