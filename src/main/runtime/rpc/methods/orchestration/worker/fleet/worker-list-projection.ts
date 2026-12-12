import {
  ORCHESTRATION_FLEET_PAGE_MAX,
  projectOrchestrationFleet,
  type FleetDurableWorker
} from '../../../../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import { resolveFleetWorkerOutcome } from '../../../../../../../shared/orchestration/fleet/orchestration-fleet-outcome-resolution'
import {
  liveWorkerTerminalAutoReleaseAt,
  type WorkerTerminalListState
} from '../../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { orchestrationReader } from '../../../../../orchestration/db/reader-worker/orchestration-reader-client'
import {
  projectWorkerAttentionInputs,
  type WorkerAttentionInput
} from '../../../../../orchestration/db/worker-terminal/worker-terminal-attention-query'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import {
  createSessionWorkerLivenessReader,
  withSleptAgentWorkers
} from '../../../../../orchestration/workers/lifecycle/session-worker-liveness'
import {
  applyFederatedFleetObservations,
  readFederatedFleetSnapshots
} from '../../../../../orchestration/legacy-remote-home/federated-fleet-snapshot'
import { readWorkerModelWaitStall } from '../../../../../orchestration/workers/turn-stops/worker-model-wait-stalls'
import { ensureSessionWorkerRecords } from '../observation/session-worker-observation'

export type WorkerListPageParams = {
  run?: string
  terminalState?: WorkerTerminalListState
  includeRemote?: boolean
  paginate?: boolean
}

export function projectWorkerFleet(args: {
  rows: ReturnType<OrchestrationDb['listWorkerTerminalResources']>
  attentionFacts: ReturnType<OrchestrationDb['getWorkerAttentionFactsForDispatches']>
  statuses: Parameters<typeof projectOrchestrationFleet>[0]['statuses']
  limit: number
  now: number
  completeProjection?: boolean
  includeModelWait?: boolean
  observeSession?: Parameters<typeof projectOrchestrationFleet>[0]['observeSession']
}) {
  const workers: FleetDurableWorker[] = args.rows.map((row) => {
    return {
      ...row,
      outcome: resolveFleetWorkerOutcome({
        attemptOutcome: args.attentionFacts.get(row.dispatchId)?.outcome ?? 'outcome_unknown',
        workerState: row.workerState,
        dispatchStatus: row.dispatchStatus
      }),
      resource: row.resource
        ? {
            id: row.resource.id,
            ownerDispatchId: row.resource.owner_dispatch_id,
            worktreeId: row.resource.worktree_id,
            paneKey: row.resource.pane_key,
            processIncarnation: row.resource.process_incarnation,
            endpointId: row.resource.endpoint_id,
            endpointIncarnation: row.resource.endpoint_incarnation,
            hostScope: row.resource.host_scope,
            ownershipState: row.resource.ownership_state,
            releaseState: row.resource.release_state,
            autoReleaseAt: liveWorkerTerminalAutoReleaseAt(row.resource),
            updatedAt: row.resource.updated_at
          }
        : null,
      handedOn: row.handedOn && {
        toDispatchId: row.handedOn.toDispatchId,
        resource: row.handedOn.resource && {
          id: row.handedOn.resource.id,
          ownerDispatchId: row.handedOn.resource.owner_dispatch_id,
          releaseState: row.handedOn.resource.release_state
        }
      }
    }
  })
  const durable = new Map(workers.map((worker) => [worker.dispatchId, worker]))
  const modelWaitFor = args.includeModelWait ? readWorkerModelWaitStall : undefined
  if (!args.completeProjection) {
    const fleet = {
      ...projectOrchestrationFleet({
        workers,
        statuses: args.statuses,
        observeSession: args.observeSession,
        modelWaitFor,
        limit: args.limit,
        now: args.now
      }),
      durable
    }
    return fleet
  }

  const projections: ReturnType<typeof projectOrchestrationFleet>['workers'] = []
  for (let offset = 0; offset < workers.length; offset += ORCHESTRATION_FLEET_PAGE_MAX) {
    projections.push(
      ...projectOrchestrationFleet({
        workers: workers.slice(offset, offset + ORCHESTRATION_FLEET_PAGE_MAX),
        statuses: args.statuses,
        observeSession: args.observeSession,
        modelWaitFor,
        limit: ORCHESTRATION_FLEET_PAGE_MAX,
        now: args.now
      }).workers
    )
  }
  const fleet = {
    workers: projections,
    page: { limit: workers.length, total: workers.length, hasMore: false, nextCursor: null },
    durable
  }
  return fleet
}

/** worker-list's projection of these rows; includeRemote layers on execution-host verdicts. */
export async function projectWorkerListFleet(
  runtime: OrcaRuntimeService,
  rows: ReturnType<OrchestrationDb['listWorkerTerminalResources']>,
  options: {
    limit: number
    completeProjection?: boolean
    includeRemote?: boolean
    includeModelWait?: boolean
    /** Withdraws the attention read while it is still queued. */
    signal?: AbortSignal
    /** Read-only callers: never install the chat host; uninstalled session records read unverifiable. */
    observeOnly?: true
    /** Attention rows read in the caller's own snapshot of `rows`; skips this read. */
    attentionInputs?: ReadonlyMap<string, WorkerAttentionInput>
  }
) {
  const db = runtime.getOrchestrationDb()
  const now = Date.now()
  const statuses = runtime.getOrchestrationFleetAgentStatusSnapshot()
  if (!options.observeOnly) {
    await ensureSessionWorkerRecords(runtime, rows)
  }
  // Off the runtime's thread: observation rows for every listed worker.
  const attention =
    options.attentionInputs ??
    (rows.length > 0
      ? await orchestrationReader().read(
          db,
          'workerAttentionInputs',
          { dispatchIds: rows.map((row) => row.dispatchId) },
          options.signal
        )
      : new Map<string, WorkerAttentionInput>())
  const fleet = projectWorkerFleet({
    rows,
    attentionFacts: projectWorkerAttentionInputs(attention, now),
    statuses,
    limit: options.limit,
    now,
    completeProjection: options.completeProjection,
    includeModelWait: options.includeModelWait,
    observeSession: withSleptAgentWorkers(
      createSessionWorkerLivenessReader(db, statuses, undefined, {
        includeResumeGuidance: true
      }),
      statuses,
      (paneKey) => runtime.sleptAgentHandleForPane(paneKey)
    )
  })
  const federated = options.includeRemote
    ? await readFederatedFleetSnapshots({
        runtime,
        db,
        dispatchIds: rows.map((row) => row.dispatchId),
        includeModelWait: options.includeModelWait
      })
    : null
  if (federated) {
    applyFederatedFleetObservations(fleet, federated, fleet.durable)
  }
  return { ...fleet, hostErrors: federated?.errors ?? [] }
}
