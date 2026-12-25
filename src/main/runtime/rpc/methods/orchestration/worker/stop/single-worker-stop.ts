import { stopAwaitingWorker } from './awaiting-worker-stop'
import { stopStructuredDispatch, unknownReceipt } from './structured-worker-dispatch-stop'
import { isWorkerAwaitingAgent } from '../../../../../orchestration/db/worker-dispatch/worker-awaiting-agent-stage'
import { cancelWorkerStartWait } from '../start/readiness/worker-start-waits'
import type { WorkerStopReceipt } from '../../../../../../../shared/orchestration/workers/orchestration-worker-stop-receipt'
import { RemoteCapabilities, RemoteStopReceipt, remoteHelpers } from './worker-stop-remote-receipt'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { RpcContext } from '../../../../core'
import { describeUnconfirmedAgentStop } from '../../../../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { hermesWorkerTurn } from '../../../../../orchestration/workers/lifecycle/hermes-worker-turn'
import {
  isWorkerStopTurnUnproven,
  setWorkerStopTurnProven
} from '../../../../../orchestration/db/worker-dispatch/worker-stop-turn-proof'
import {
  ORCHESTRATION_WORKER_STOP_HELPERS_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_STOP_VERDICT_RUNTIME_CAPABILITY
} from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { RuntimeTerminalClose } from '../../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { inspectWorkerTerminal } from '../observation/worker-observation'
import { resolvePinnedFederatedServer } from '../../../../../orchestration/legacy-remote-home/pinned-federated-server'
import { refuseFederatedStopWhileKeptOpen } from '../worker-keep-open'
import { archiveWorkerOutputBeforeStop } from './worker-stop-archive'
import { resolveStructuredWorkerForDispatch } from '../../structured-workers/orchestration-structured-worker-lifecycle'
import { isStructuredWorkerHandle } from '../../../../../../../shared/orchestration/workers/structured-worker-handle'
import { errorMessage } from '../../../../../../../shared/errors/error-message'
import { bounceStoppedWorkerUnreadMail } from '../../../../../orchestration/workers/reports/unread-worker-mail-bounce'

export type StopMutation = RpcContext['orchestrationMutation']

/** Fence and stop exactly one Dispatch's worker, as worker-stop always has. */
export async function stopSingleWorker(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  orchestrationMutation: StopMutation
): Promise<WorkerStopReceipt> {
  const db = runtime.getOrchestrationDb()
  const federated = db.getFederatedDispatch(dispatchId)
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
      runtime.callOrchestrationWorkerServer(
        server.environmentId,
        method,
        params,
        30_000,
        requestId ? { orchestrationRequestId: requestId } : undefined,
        { expectedEnvironmentPairingRevision: server.pairingRevision }
      )
    const begun = db.beginWorkerStop(dispatchId, runtime.getRuntimeId())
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
          { dispatchId },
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
          db.markWorkerStopUnknown(
            dispatchId,
            `Connected server ${server.name} cannot prove the worker stop outcome.`
          ),
          'none'
        )
      }
      const remote = RemoteStopReceipt.parse(
        await call('orchestration.federationStop', { dispatchId }, orchestrationMutation.requestId)
      )
      if (remote.state === 'stopped') {
        const worker = db.reconcileFederatedWorkerStop(dispatchId)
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
        db.resumeFederatedWorkerForTerminalRelay(dispatchId)
        await runtime
          .syncOrchestrationFederatedDispatchAfterCurrent(dispatchId)
          .catch(() => undefined)
        return {
          dispatchId,
          state: db.getWorkerDispatch(dispatchId)?.state ?? remote.state,
          alreadySettled: true,
          processAction: 'none',
          ...remoteHelpers(remote, status, server.name)
        }
      }
      return {
        ...unknownReceipt(
          dispatchId,
          db.markWorkerStopUnknown(
            dispatchId,
            remote.lastError ?? `The worker server returned ${remote.state}.`
          ),
          remote.processAction
        ),
        ...remoteHelpers(remote, status, server.name)
      }
    } catch (error) {
      const reason = errorMessage(error)
      return unknownReceipt(dispatchId, db.markWorkerStopUnknown(dispatchId, reason), 'unknown')
    }
  }

  const awaitingAgent = isWorkerAwaitingAgent(db.getWorkerDispatch(dispatchId))
  const begun = db.beginWorkerStop(dispatchId, runtime.getRuntimeId())
  cancelWorkerStartWait(dispatchId)
  if (begun.disposition === 'already_settled') {
    return settledReceipt(dispatchId, begun.worker.state)
  }
  if (begun.disposition === 'context_only') {
    if (!begun.alreadySettled) {
      runtime.notifyMessageArrived(`dispatch:${dispatchId}`, 'status')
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
      db.markWorkerStopUnknown(dispatchId, 'The Dispatch has no recorded agent terminal.'),
      'unknown'
    )
  }
  if (awaitingAgent) {
    return stopAwaitingWorker(runtime, db, dispatchId, handle)
  }
  if (isStructuredWorkerHandle(handle)) {
    // Install the structured host after restart or observation/close stay unknown forever.
    await runtime.ensureStructuredAgentSessionHost().catch((error: unknown) => {
      console.warn('[orchestration] structured host install failed before stop', handle, error)
    })
  }
  const observation = await inspectWorkerTerminal(runtime, db, dispatchId)
  const liveHandle = observation.terminalHandle ?? handle
  // The host exit can settle this stop while terminal inspection is awaiting inventory.
  if (db.getWorkerDispatch(dispatchId)?.state === 'stopped') {
    bounceStoppedWorkerUnreadMail(runtime, db, dispatchId)
    runtime.notifyMessageArrived(`dispatch:${dispatchId}`, 'status')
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
      db.markWorkerStopUnknown(
        dispatchId,
        `The recorded worker process is ${observation.status}; no terminal was closed.`
      ),
      'none'
    )
  }
  const resource = db.getWorkerTerminalResourceByOwner(dispatchId)
  if (!resource || resource.ownership_state !== 'owned') {
    const ownership = resource?.ownership_state ?? 'unproven'
    return unknownReceipt(
      dispatchId,
      db.markWorkerStopUnknown(
        dispatchId,
        `The worker terminal is ${ownership}; no terminal was closed.`
      ),
      'none'
    )
  }
  const turn = hermesWorkerTurn(runtime, observation.terminal)
  if (turn && !turn.ended()) {
    setWorkerStopTurnProven(db, dispatchId, false)
    if (await turn.interrupt()) {
      setWorkerStopTurnProven(db, dispatchId, true)
    }
  }
  archiveWorkerOutputBeforeStop({
    runtime,
    db,
    dispatchId,
    terminalHandle: liveHandle,
    attachedAt: begun.worker.created_at
  })
  const structured = resolveStructuredWorkerForDispatch(db, dispatchId)
  if (structured) {
    return stopStructuredDispatch(runtime, db, dispatchId, structured)
  }
  const closed = await runtime
    .closeTerminal(liveHandle)
    .then((close) => ({ close }) as const)
    .catch((error: unknown) => ({ error: errorMessage(error) }) as const)
  const unproven = settleStopAfterClose(db, dispatchId, closed)
  if (unproven) {
    return unproven
  }
  bounceStoppedWorkerUnreadMail(runtime, db, dispatchId)
  runtime.notifyMessageArrived(`dispatch:${dispatchId}`, 'status')
  return {
    dispatchId,
    state: db.getWorkerDispatch(dispatchId)?.state ?? 'stopped',
    alreadySettled: false,
    processAction: 'closed_agent_terminal',
    ...('close' in closed ? { close: closed.close } : {})
  }
}

/** Settles the stop, or returns the receipt of a close that did not prove it. */
function settleStopAfterClose(
  db: OrchestrationDb,
  dispatchId: string,
  closed: { close: RuntimeTerminalClose } | { error: string }
): WorkerStopReceipt | null {
  const worker = db.getWorkerDispatch(dispatchId)
  // A concurrent process exit already proves and settles stop; do not re-settle or report uncertainty.
  if (worker?.state === 'stopped') {
    return null
  }
  const processAction = 'error' in closed ? 'unknown' : 'closed_agent_terminal'
  // The pane's exit already recorded this stop's outcome.
  if (worker && worker.state !== 'stopping') {
    return unknownReceipt(dispatchId, worker, processAction)
  }
  if ('error' in closed) {
    return unknownReceipt(
      dispatchId,
      db.markWorkerStopUnknown(dispatchId, closed.error),
      processAction
    )
  }
  if (!closed.close.ptyKilled || (worker && isWorkerStopTurnUnproven(worker))) {
    // Tab retirement, or a killed PTY whose turn runs elsewhere, does not prove the agent stopped.
    return unknownReceipt(
      dispatchId,
      db.markWorkerStopUnknown(dispatchId, describeUnconfirmedAgentStop(closed.close)),
      processAction
    )
  }
  db.settleWorkerStop(dispatchId)
  return null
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
