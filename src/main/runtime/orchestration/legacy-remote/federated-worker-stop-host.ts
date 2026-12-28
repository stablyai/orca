import type { OrcaRuntimeService } from '../../orca-runtime'
import type { WorkerStopReceipt } from '../../../../shared/orchestration/workers/orchestration-worker-stop-receipt'
import { archiveWorkerOutputBeforeStop } from '../../rpc/methods/orchestration/worker/stop/worker-stop-archive'
import { describeUnconfirmedAgentStop } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { isUserKeptWorkerTerminalOwner } from '../db/worker-terminal/worker-terminal-user-keep'
import {
  withHermesWorkerTurn,
  type HermesWorkerTurn
} from '../workers/lifecycle/hermes-worker-turn'
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  inspectRemoteAttachment,
  observeRemoteAttachmentLiveness
} from './federation-attachment-observation'
import { isStopUnknownProcessGone } from '../db/worker-terminal/worker-terminal-auto-release'
import { closeStoppedWorkerTerminals } from '../../rpc/methods/orchestration/worker/release/worker-bound-terminal-close'

/** Close the exact attached worker this host runs for its home. */
export async function stopRemoteAttachment(
  runtime: OrcaRuntimeService,
  params: { dispatchId: string }
): Promise<WorkerStopReceipt> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const begun = db.remoteStops.beginRemoteAttachmentStop(params.dispatchId)
  if (['succeeded', 'failed', 'stopped', 'abandoned'].includes(begun.state)) {
    return {
      dispatchId: params.dispatchId,
      state: begun.state,
      alreadySettled: true,
      processAction: 'none'
    }
  }
  const observation = await inspectRemoteAttachment(runtime, params.dispatchId)
  if (!observation.exact || !observation.terminal) {
    // After a host restart, process-table proof of exit settles stop without touching any other terminal (#49602).
    const liveness = await observeRemoteAttachmentLiveness(runtime, params.dispatchId)
    if (liveness.terminal === null && liveness.exact && liveness.status === 'exited') {
      const attachment = db.remoteStops.settleRemoteAttachmentStop(params.dispatchId)
      await closeStoppedWorkerTerminals(runtime, db, params.dispatchId)
      return {
        dispatchId: params.dispatchId,
        state: attachment.state,
        alreadySettled: false,
        processAction: 'none'
      }
    }
    const attachment = db.remoteStops.markRemoteAttachmentStopUnknown(
      params.dispatchId,
      `The recorded worker process is ${observation.status}; no terminal was closed.`,
      isStopUnknownProcessGone(
        observation.status,
        db.workerTerminals.getWorkerTerminalResourceByOwner(params.dispatchId)
      )
    )
    return {
      dispatchId: params.dispatchId,
      state: attachment.state,
      alreadySettled: false,
      processAction: 'none',
      lastError: attachment.last_error
    }
  }
  const { handle } = observation.terminal
  return withHermesWorkerTurn(runtime, observation.terminal, (turn) =>
    closeAttachedWorkerTerminal(runtime, params, handle, begun.created_at, turn)
  )
}

async function closeAttachedWorkerTerminal(
  runtime: OrcaRuntimeService,
  params: { dispatchId: string },
  terminalHandle: string,
  attachedAt: string,
  turn: HermesWorkerTurn | null
): Promise<WorkerStopReceipt> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const turnEnded = !turn || (await turn.stop())
  // The user may have kept the pane open during that wait.
  if (isUserKeptWorkerTerminalOwner(db, params.dispatchId)) {
    const attachment = db.remoteStops.markRemoteAttachmentStopUnknown(
      params.dispatchId,
      'The worker terminal is retained; no terminal was closed.'
    )
    return {
      dispatchId: params.dispatchId,
      state: attachment.state,
      alreadySettled: false,
      processAction: 'none',
      lastError: attachment.last_error
    }
  }
  archiveWorkerOutputBeforeStop({
    workers: runtime.parts.workers,
    db,
    dispatchId: params.dispatchId,
    terminalHandle,
    attachedAt
  })
  try {
    const close = await runtime.parts.tabClose.closeTerminal(terminalHandle)
    if (!close.ptyKilled || !turnEnded) {
      // The tab is retired but the process or its turn was never confirmed stopped, so
      // the coordinator must not be told this dispatch reached 'stopped'.
      const attachment = db.remoteStops.markRemoteAttachmentStopUnknown(
        params.dispatchId,
        describeUnconfirmedAgentStop(close)
      )
      if (close.ptyKilled) {
        await closeStoppedWorkerTerminals(runtime, db, params.dispatchId)
      }
      return {
        dispatchId: params.dispatchId,
        state: attachment.state,
        alreadySettled: false,
        processAction: 'closed_agent_terminal',
        lastError: attachment.last_error,
        close
      }
    }
    const attachment = db.remoteStops.settleRemoteAttachmentStop(params.dispatchId)
    await closeStoppedWorkerTerminals(runtime, db, params.dispatchId)
    return {
      dispatchId: params.dispatchId,
      state: attachment.state,
      alreadySettled: false,
      processAction: 'closed_agent_terminal',
      close
    }
  } catch (error) {
    const reason = errorMessage(error)
    const attachment = db.remoteStops.markRemoteAttachmentStopUnknown(params.dispatchId, reason)
    return {
      dispatchId: params.dispatchId,
      state: attachment.state,
      alreadySettled: false,
      processAction: 'unknown',
      lastError: reason
    }
  }
}
