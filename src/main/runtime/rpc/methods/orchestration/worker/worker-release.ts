import { OrchestrationError } from '../../../../orchestration/orchestration-error'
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
import { closeWorkerBoundTerminals } from './release/worker-bound-terminal-close'
import { releaseFailedPreHandoverStructuredWorker } from './release/structured-worker-release-stop'
import { isStructuredWorkerHandle } from '../../../../../../shared/orchestration/workers/structured-worker-handle'
import {
  readRetainedWorkerReleaseState,
  settleProvenExitedWorkerTerminal
} from './release/worker-release-proven-exit'

export const ORCHESTRATION_WORKER_RELEASE_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.workerRelease',
    access: { kind: 'writes', targets: { dispatch: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    params: WorkerDispatchParams,
    handler: async (params, { runtime, orchestrationMutation }): Promise<WorkerReleaseReceipt> => {
      const db = runtime.getOrchestrationDb()
      const federated = db.getFederatedDispatch(params.dispatch)
      if (federated) {
        if (!orchestrationMutation) {
          throw new OrchestrationError(
            'invalid_argument',
            'Remote worker-release requires a durable retry request.'
          )
        }
        db.endFederatedHomeAutoRelease(params.dispatch)
        return releaseFederatedWorker({
          runtime,
          server: await resolvePinnedFederatedServer(runtime, federated),
          federated,
          dispatchId: params.dispatch,
          requestId: orchestrationMutation.requestId
        })
      }
      const requested = db.requestWorkerTerminalRelease(params.dispatch)
      if (requested.disposition === 'released') {
        await closeWorkerBoundTerminals(runtime, db, params.dispatch)
        runtime.notifyMessageArrived(`dispatch:${params.dispatch}`, 'status')
        return {
          dispatchId: params.dispatch,
          state: 'released',
          processAction: 'none',
          archive: null
        }
      }
      if (requested.disposition === 'already_released') {
        if (!requested.resource) {
          await closeWorkerBoundTerminals(runtime, db, params.dispatch)
        }
        return {
          dispatchId: params.dispatch,
          state: 'already_released',
          processAction: 'none',
          archive: archiveSummary(requested.resource)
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
        if (isStructuredWorkerHandle(resource.terminal_handle)) {
          // As a requested release does: after restart the exit proof reads the chat records this installs.
          await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
        }
        const exited = await settleProvenExitedWorkerTerminal({
          runtime,
          db,
          dispatchId: params.dispatch,
          resource,
          expectedAttempt: requested.attempt
        })
        if (exited) {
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
          archive: archiveSummary(current.resource)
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
    params: WorkerRetainParams,
    handler: async (params, { runtime, orchestrationMutation }): Promise<WorkerReleaseReceipt> => {
      const db = runtime.getOrchestrationDb()
      const federated = db.getFederatedDispatch(params.dispatch)
      if (federated) {
        if (!orchestrationMutation) {
          throw new OrchestrationError(
            'invalid_argument',
            'Remote worker-keep-open requires a durable retry request.'
          )
        }
        db.endFederatedHomeAutoRelease(params.dispatch)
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
        db.getRemoteDispatchAttachment(params.dispatch)
          ? db.retainRemoteAttachmentTerminalResource(params.dispatch)
          : db.retainWorkerTerminalResource(params.dispatch)
      )
    }
  }),
  ORCHESTRATION_WORKER_LIST_METHOD,
  ...ORCHESTRATION_WORKER_KEEP_OPEN_METHODS
]
