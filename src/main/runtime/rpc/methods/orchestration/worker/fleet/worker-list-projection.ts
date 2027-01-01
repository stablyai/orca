import {
  ORCHESTRATION_FLEET_PAGE_MAX,
  projectOrchestrationFleet,
  type FleetDurableWorker
} from '#shared/orchestration/fleet/orchestration-fleet-projection'
import { resolveFleetWorkerOutcome } from '#shared/orchestration/fleet/orchestration-fleet-outcome-resolution'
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
import type { FederatedFleetObservation } from '#shared/rpc-contract/orchestration/orchestration-rpc-results'
import type { WorkerGui } from '#shared/orchestration/workers/worker-gui'
import { readWorkerModelWaitStall } from '../../../../../orchestration/workers/turn-stops/worker-model-wait-stalls'
import { ensureSessionWorkerRecords } from '../observation/session-worker-observation'
import { confirmRestingAgents } from './resting-agent-confirmation'

export type WorkerListPageParams = {
  run?: string
  terminalState?: WorkerTerminalListState
  includeRemote?: boolean
  paginate?: boolean
}

export function projectWorkerFleet(args: {
  rows: ReturnType<OrchestrationDb['terminalListing']['listWorkerTerminalResources']>
  attentionFacts: ReturnType<
    OrchestrationDb['terminalListing']['getWorkerAttentionFactsForDispatches']
  >
  statuses: Parameters<typeof projectOrchestrationFleet>[0]['statuses']
  limit: number
  now: number
  completeProjection?: boolean
  includeModelWait?: boolean
  observeSession?: Parameters<typeof projectOrchestrationFleet>[0]['observeSession']
}) {
  const workers: FleetDurableWorker[] = args.rows.map((row) => {
    const facts = args.attentionFacts.get(row.dispatchId)
    return {
      ...row,
      neverAttached: facts?.neverAttached,
      outcome: resolveFleetWorkerOutcome({
        attemptOutcome: facts?.outcome ?? 'outcome_unknown',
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
  rows: ReturnType<OrchestrationDb['terminalListing']['listWorkerTerminalResources']>,
  options: {
    limit: number
    completeProjection?: boolean
    includeRemote?: boolean
    includeModelWait?: boolean
    /** Withdraws the attention read while it is still queued. */
    signal?: AbortSignal
  }
) {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const now = Date.now()
  const statuses = await confirmRestingAgents(
    runtime,
    rows,
    runtime.parts.orchestration.getOrchestrationFleetAgentStatusSnapshot(),
    now
  )
  await ensureSessionWorkerRecords(runtime, rows)
  // Off the runtime's thread: observation rows for every listed worker.
  const attention =
    rows.length > 0
      ? await orchestrationReader().read(
          db,
          'workerAttentionInputs',
          { dispatchIds: rows.map((row) => row.dispatchId) },
          options.signal
        )
      : new Map<string, WorkerAttentionInput>()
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
      (paneKey) => runtime.parts.resume.sleptAgentHandleForPane(paneKey)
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
  return {
    ...fleet,
    hostErrors: federated?.errors ?? [],
    remoteGui: federated ? remoteGuiOf(federated.observations) : null
  }
}

/** The GUI labels paired servers report for the workers they run, keyed by Dispatch. */
function remoteGuiOf(
  observations: ReadonlyMap<string, FederatedFleetObservation>
): Map<string, string | null> {
  const gui = new Map<string, string | null>()
  for (const [dispatchId, observation] of observations) {
    if (observation.guiLabel !== undefined) {
      gui.set(dispatchId, observation.guiLabel)
    }
  }
  return gui
}

/** A local worker is named by this Orca's live tab or chat; a paired server's worker by its host's label. */
export function workerListGuiFields(
  runtime: {
    parts: { mail?: { orchestrationSenderNames?: { workerGui?(dispatchId: string): WorkerGui } } }
  } | null,
  remoteGui: ReadonlyMap<string, string | null> | null,
  dispatchId: string
): { guiLabel: string | null; guiTarget: WorkerGui['target'] } {
  const local = runtime?.parts?.mail?.orchestrationSenderNames?.workerGui?.(dispatchId) ?? {
    label: null,
    target: null
  }
  const remoteLabel = remoteGui?.get(dispatchId)
  const gui =
    local.label === null && local.target === null && remoteLabel !== undefined
      ? { label: remoteLabel, target: null }
      : local
  return { guiLabel: gui.label, guiTarget: gui.target }
}
