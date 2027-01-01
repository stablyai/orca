import type {
  FleetModelWait,
  OrchestrationFleetWorker
} from '#shared/orchestration/fleet/orchestration-fleet-projection'
import type { OrchestrationDb } from '../db/orchestration-db'
import { exposeDispatchContext } from '../../rpc/methods/orchestration/worker/observation/dispatch-context-exposure'
import { OrchestrationError } from '../orchestration-error'
import { liveFederatedHomeAutoReleaseAt } from '../terminal-authority/release/worker-terminal-ownership'
import type { DispatchContextRow, FederatedDispatchRow } from '../db/orchestration-records'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  callFederatedWorkerShow,
  exposeFederatedWorkerObservation,
  exposeWorker,
  projectFleetWorkerPage
} from '../../rpc/methods/orchestration/worker/observation/worker-observation'
import { resolvePinnedFederatedServer } from './pinned-federated-server'
import { applyFederatedFleetObservations } from './federated-fleet-snapshot'
import { applyConfirmedFederatedReleaseHomeProjection } from './federated-worker-release'

/** Query host evidence: push-fed fleet snapshots cover only local panes and would fabricate unverifiable for federated workers. */
function projectFederatedFleetWorker(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  dispatchId: string
  environmentId: string
  observation: {
    status?: string
    exactWorker: boolean
    reason?: string
    modelWait?: FleetModelWait
  }
  autoReleaseAt: string | null
}): OrchestrationFleetWorker | null {
  const fleet = projectFleetWorkerPage(args.runtime, args.db, args.dispatchId)
  if (!fleet) {
    return null
  }
  const observed = args.observation
  applyFederatedFleetObservations(
    fleet,
    {
      observations: new Map([
        [
          args.dispatchId,
          {
            // A non-exact identity can never prove either liveness or exit.
            status:
              observed.exactWorker && (observed.status === 'live' || observed.status === 'exited')
                ? observed.status
                : ('unverifiable' as const),
            exactWorker: observed.exactWorker,
            ...(observed.reason ? { reason: observed.reason } : {}),
            ...(args.autoReleaseAt ? { autoReleaseAt: args.autoReleaseAt } : {}),
            ...(observed.modelWait ? { modelWait: observed.modelWait } : {})
          }
        ]
      ]),
      errors: [],
      hosts: new Map([[args.dispatchId, args.environmentId]])
    },
    fleet.durable
  )
  return fleet.workers[0] ?? null
}

export async function showFederatedWorker(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  dispatchId: string
  dispatch: DispatchContextRow
  federated: FederatedDispatchRow
}) {
  const { runtime, db, dispatchId } = args
  if (!db.workerDispatches.getWorkerDispatch(dispatchId)) {
    throw new OrchestrationError(
      'dispatch_not_found',
      `Federated Worker Dispatch ${dispatchId} has no worker record.`
    )
  }
  const observationFence = db.observationFences.captureFederatedDispatchObservationFence(dispatchId)
  if (!observationFence) {
    throw new OrchestrationError(
      'dispatch_not_found',
      `Federated Worker Dispatch ${dispatchId} has no observation projection.`
    )
  }
  const server = await resolvePinnedFederatedServer(runtime, args.federated)
  runtime.parts.orchestration.ensureOrchestrationFederationRelay(args.dispatch.run_id)
  const remote = await callFederatedWorkerShow(runtime, args.federated)
  const attachment = remote.attachment
  const settlementQueued =
    attachment.state === 'succeeded' ||
    (attachment.state === 'failed' && attachment.stage === 'worker_report_queued')
  const observationProjected = db.observationFences.projectFederatedDispatchObservation(
    observationFence,
    () => {
      reconcileFederatedAttachment({ db, dispatchId, remote, settlementQueued })
    }
  )
  if (settlementQueued) {
    await runtime.parts.orchestration
      .syncOrchestrationFederatedDispatchAfterCurrent(dispatchId)
      .catch(() => undefined)
  }
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  if (!worker) {
    throw new OrchestrationError(
      'dispatch_not_found',
      `Worker Dispatch ${dispatchId} was not found after remote reconciliation.`
    )
  }
  const observation = exposeFederatedWorkerObservation(remote.observation, observationProjected)
  // A deadline from an observation the fence rejected is as stale as the observation.
  const autoReleaseAt =
    (observationProjected ? remote.autoReleaseAt : null) ??
    liveFederatedHomeAutoReleaseAt(db.federatedDispatches.getFederatedDispatch(dispatchId))
  return {
    dispatch: exposeDispatchContext(
      db.dispatches.getDispatchContextById(dispatchId) ?? args.dispatch
    ),
    worker: exposeWorker(worker),
    projection: projectFederatedFleetWorker({
      runtime,
      db,
      dispatchId,
      environmentId: server.environmentId,
      observation,
      autoReleaseAt
    }),
    server: { environmentId: server.environmentId, name: server.name },
    remoteRuntimeEpoch:
      db.federatedDispatches.getFederatedDispatch(dispatchId)?.remote_runtime_epoch ??
      (observationProjected ? remote.runtimeEpoch : null),
    terminal: observationProjected ? remote.terminal : null,
    observation,
    autoReleaseAt,
    // The label the execution host's GUI shows; navigation stays on that host. A rejected observation is stale.
    guiLabel: observationProjected ? (remote.guiLabel ?? null) : null,
    guiTarget: null
  }
}

function reconcileFederatedAttachment(args: {
  db: OrchestrationDb
  dispatchId: string
  remote: Awaited<ReturnType<typeof callFederatedWorkerShow>>
  settlementQueued: boolean
}): void {
  const { db, dispatchId, remote } = args
  const attachment = remote.attachment
  const projected = db.workerStages.updateWorkerSetupEvidence({
    dispatchId,
    setupState: attachment.setup_state,
    effects: attachment.effects
  }).worker
  if (attachment.state === 'stopped' && ['stopping', 'stop_unknown'].includes(projected.state)) {
    db.workerStops.reconcileFederatedWorkerStop(dispatchId)
  } else if (
    !args.settlementQueued &&
    ['ready', 'failed', 'stopped', 'start_unknown'].includes(attachment.state)
  ) {
    db.federatedWorkerStarts.reconcileFederatedWorkerStart({
      dispatchId,
      state: attachment.state as 'ready' | 'failed' | 'stopped' | 'start_unknown',
      stage: attachment.stage,
      lastError: attachment.last_error,
      worktreeId: attachment.worktree_id,
      terminalHandle: attachment.terminal_handle,
      setupState: attachment.setup_state,
      effects: attachment.effects,
      residualResources: attachment.residualResources
    })
  }
  if (attachment.stage === 'released') {
    applyConfirmedFederatedReleaseHomeProjection(db, dispatchId)
  }
  if (attachment.state === 'ready' && attachment.worktree_id && attachment.terminal_handle) {
    db.federatedDispatches.updateFederatedDispatchResources({
      dispatchId,
      remoteRuntimeEpoch: remote.runtimeEpoch,
      worktreeId: attachment.worktree_id,
      terminalHandle: attachment.terminal_handle
    })
  } else {
    db.federatedDispatches.updateFederatedDispatchRuntimeEpoch(dispatchId, remote.runtimeEpoch)
  }
}
