import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { isEndedByStop } from '../../../../orchestration/db/worker-dispatch/worker-stop-turn-proof'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import {
  releaseFederatedWorker,
  retainFederatedWorker
} from '../../../../orchestration/legacy-remote-home/federated-worker-release'
import { ORCHESTRATION_WORKER_LIST_METHOD } from './worker-list-method'
import { resolvePinnedFederatedServer } from '../../../../orchestration/legacy-remote-home/pinned-federated-server'
import {
  archiveSummary,
  exposeWorkerRetainReceipt
} from './release/worker-terminal-resource-presentation'
import {
  completeWorkerTerminalRelease,
  type WorkerReleaseReceipt
} from './release/worker-release-completion'
import {
  WorkerDispatchParams,
  WorkerRetainParams
} from '../../../../../../shared/rpc-contract/orchestration/orchestration-worker-release-schemas-params'
import { ORCHESTRATION_WORKER_KEEP_OPEN_METHODS } from './worker-keep-open'
import {
  closeStoppedWorkerTerminals,
  closeWorkerBoundTerminals
} from './release/worker-bound-terminal-close'
import { releaseFailedPreHandoverStructuredWorker } from './release/structured-worker-release-stop'
import {
  readRetainedWorkerReleaseState,
  settleProvenExitedWorkerTerminal
} from './release/worker-release-proven-exit'
import { workerKeepOpenReason } from '../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import { keptOpenReleaseRefusal } from '../../../../orchestration/db/worker-terminal/worker-terminal-user-keep'
import { archiveFinishedCodexWorker } from './codex-worker-thread'
import { workerWorktreeProvenRemoved } from './release/worker-worktree-removal-proof'

/** The exit that settled a stop may have released the worker's terminal without closing what it opened. */
export async function closeTerminalsLeftByStop(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string
): Promise<void> {
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  if (worker && isEndedByStop(worker)) {
    await closeStoppedWorkerTerminals(runtime, db, dispatchId)
  }
}

export const ORCHESTRATION_WORKER_RELEASE_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.workerRelease',
    access: { kind: 'writes', targets: { dispatch: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerDispatchParams,
    handler: async (params, { runtime, orchestrationMutation }): Promise<WorkerReleaseReceipt> => {
      const db = runtime.parts.orchestration.getOrchestrationDb()
      const federated = db.federatedDispatches.getFederatedDispatch(params.dispatch)
      if (federated) {
        if (!orchestrationMutation) {
          throw new OrchestrationError(
            'invalid_argument',
            'Remote worker-release requires a durable retry request.'
          )
        }
        db.federatedAutoReleases.endFederatedHomeAutoRelease(params.dispatch)
        return releaseFederatedWorker({
          runtime,
          server: await resolvePinnedFederatedServer(runtime, federated),
          federated,
          dispatchId: params.dispatch,
          requestId: orchestrationMutation.requestId
        })
      }
      const requested = db.terminalReleases.requestWorkerTerminalRelease(params.dispatch)
      if (requested.disposition === 'released') {
        await closeWorkerBoundTerminals(runtime, db, params.dispatch)
        runtime.parts.mail.notifyMessageArrived(`dispatch:${params.dispatch}`, 'status')
        return {
          dispatchId: params.dispatch,
          state: 'released',
          processAction: 'none',
          archive: null
        }
      }
      if (requested.disposition === 'already_released') {
        const { resource } = requested
        await (resource
          ? closeTerminalsLeftByStop(runtime, db, params.dispatch)
          : closeWorkerBoundTerminals(runtime, db, params.dispatch))
        return {
          dispatchId: params.dispatch,
          state: 'already_released',
          processAction: 'none',
          archive: archiveSummary(resource)
        }
      }
      if (requested.disposition === 'retained') {
        const resource = requested.resource
        if (!resource && requested.reason === 'no_owned_resource') {
          const structuredRelease = await releaseFailedPreHandoverStructuredWorker({
            runtime,
            db,
            dispatchId: params.dispatch
          })
          if (structuredRelease) {
            return structuredRelease
          }
        }
        if (!resource || resource.owner_dispatch_id !== params.dispatch) {
          // Nothing of its own to prove: a former owner's lookup keeps its lineage summary as it always has.
          return {
            dispatchId: params.dispatch,
            state: 'retained',
            reason: requested.reason,
            processAction: 'none',
            archive: archiveSummary(resource)
          }
        }
        const userKept = workerKeepOpenReason(resource) === 'user_kept'
        const exited =
          userKept && !(await workerWorktreeProvenRemoved(runtime.parts.workspaceRemoval, resource))
            ? null
            : await settleProvenExitedWorkerTerminal({
                runtime,
                db,
                dispatchId: params.dispatch,
                resource,
                expectedAttempt: requested.attempt,
                allowUserKept: userKept
              })
        if (exited) {
          archiveFinishedCodexWorker(db, resource)
          await closeWorkerBoundTerminals(runtime, db, exited.origin_dispatch_id)
          return {
            dispatchId: params.dispatch,
            state: 'released',
            processAction: 'none',
            archive: archiveSummary(exited)
          }
        }
        // The proof awaited; a keep-open, transfer or release since then decides what this receipt says.
        const current = readRetainedWorkerReleaseState(
          db,
          params.dispatch,
          resource,
          requested.reason,
          requested.attempt
        )
        if (current.disposition === 'already_released') {
          return {
            dispatchId: params.dispatch,
            state: 'already_released',
            processAction: 'none',
            archive: archiveSummary(current.resource)
          }
        }
        return {
          dispatchId: params.dispatch,
          state: 'retained',
          reason: current.reason,
          processAction: 'none',
          archive: archiveSummary(current.resource),
          ...(current.reason === 'user_kept'
            ? { lastError: keptOpenReleaseRefusal(params.dispatch) }
            : {})
        }
      }
      return completeWorkerTerminalRelease({
        runtime,
        db,
        dispatchId: params.dispatch,
        resource: requested.resource
      })
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerRetain',
    access: { kind: 'writes', targets: { dispatch: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkerRetainParams,
    handler: async (params, { runtime, orchestrationMutation }): Promise<WorkerReleaseReceipt> => {
      const db = runtime.parts.orchestration.getOrchestrationDb()
      const federated = db.federatedDispatches.getFederatedDispatch(params.dispatch)
      if (federated) {
        if (!orchestrationMutation) {
          throw new OrchestrationError(
            'invalid_argument',
            'Remote worker-keep-open requires a durable retry request.'
          )
        }
        db.federatedAutoReleases.endFederatedHomeAutoRelease(params.dispatch)
        const forwarded = await retainFederatedWorker({
          runtime,
          server: await resolvePinnedFederatedServer(runtime, federated),
          federated,
          dispatchId: params.dispatch,
          requestId: orchestrationMutation.requestId
        })
        if (forwarded) {
          return forwarded
        }
      }
      return exposeWorkerRetainReceipt(
        params.dispatch,
        db.remoteAttachments.getRemoteDispatchAttachment(params.dispatch)
          ? db.terminalArchives.retainRemoteAttachmentTerminalResource(params.dispatch)
          : db.terminalArchives.retainWorkerTerminalResource(
              params.dispatch,
              undefined,
              params.keepOpenSource
            )
      )
    }
  }),
  ORCHESTRATION_WORKER_LIST_METHOD,
  ...ORCHESTRATION_WORKER_KEEP_OPEN_METHODS
]
