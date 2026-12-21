import { groupFederatedDispatches } from './federated-fleet-host-groups'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { ORCHESTRATION_FEDERATION_FLEET_SNAPSHOT_RUNTIME_CAPABILITY } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import {
  refreshOrchestrationFleetLivenessAttention,
  type FleetDurableWorker,
  type FleetModelWait,
  type OrchestrationFleetPage
} from '../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import { withFailedDispatchInspection } from '../../../../shared/orchestration/fleet/orchestration-fleet-next-action'
import { projectFleetNextAction } from '../../../../shared/orchestration/fleet/orchestration-fleet-worker-projection'
import { getOrchestrationPeerCapabilityCache } from '../federation/orchestration-peer-capability-cache'
import { liveFederatedHomeAutoReleaseAt } from '../terminal-authority/release/worker-terminal-ownership'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { FederatedDispatchRow } from '../db/orchestration-records'
import { OrchestrationError } from '../orchestration-error'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { resolvePinnedFederatedServer } from './pinned-federated-server'
import { applyConfirmedFederatedReleaseHomeProjection } from './federated-worker-release'

/** How many paired servers are asked at once. */
export const FLEET_HOST_CONCURRENCY = 4
/** How long one server's answer is waited for. */
export const FLEET_HOST_TIMEOUT_MS = 3_000
const FLEET_TOTAL_TIMEOUT_MS = 5_000

export type FederatedFleetObservation = {
  status: 'live' | 'unverifiable' | 'exited'
  exactWorker: boolean
  reason?: string
  /** Hosts that release settled workers on their own report it; older hosts omit both. */
  released?: boolean
  autoReleaseAt?: string
  modelWait?: FleetModelWait
}

export type FederatedFleetHostError = {
  environmentId: string
  name: string
  code: 'capability_unsupported' | 'host_unavailable' | 'home_budget_exhausted' | 'peer_changed'
  dispatchIds: string[]
}

/** What a snapshot read needs of the runtime: the paired servers and a call to one. */
export type FederatedFleetRuntime = Pick<
  OrcaRuntimeService,
  'resolveOrchestrationWorkerServer' | 'callOrchestrationWorkerServer'
>

export async function readFederatedFleetSnapshots(args: {
  runtime: FederatedFleetRuntime
  db: OrchestrationDb
  dispatchIds: readonly string[]
  /** Their federated rows, when the caller already read them. */
  rows?: readonly FederatedDispatchRow[]
  includeModelWait?: boolean
}): Promise<{
  observations: Map<string, FederatedFleetObservation>
  errors: FederatedFleetHostError[]
  hosts: Map<string, string>
  homeAutoReleases: Map<string, string>
}> {
  const groups = groupFederatedDispatches(args)
  const deadline = Date.now() + FLEET_TOTAL_TIMEOUT_MS
  const results = await mapWithConcurrency(groups, FLEET_HOST_CONCURRENCY, async (group) => {
    const dispatchIds = group.dispatches.map((dispatch) => dispatch.dispatch_id)
    const observationFences = args.db.captureFederatedDispatchObservationFences(dispatchIds)
    const error = (code: FederatedFleetHostError['code']): FederatedFleetHostError => ({
      environmentId: group.environmentId,
      name: group.name,
      code,
      dispatchIds
    })
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      return { observations: [], error: error('home_budget_exhausted') }
    }
    const timeoutMs = Math.min(FLEET_HOST_TIMEOUT_MS, remaining)
    const first = group.dispatches[0]
    // A queued row's epoch can predate the fence; the fence is what the projection is checked against.
    const firstFence = observationFences.get(first.dispatch_id)
    const captureEpoch = firstFence ? firstFence.remote_runtime_epoch : first.remote_runtime_epoch
    const cache = getOrchestrationPeerCapabilityCache(args.runtime)
    let observedCapabilityEpoch: string | null = null
    try {
      const server = await resolvePinnedFederatedServer(args.runtime, first)
      // Shipped hosts serve this method without advertising it.
      const known = cache.knownSupport(
        first.peer_fingerprint,
        captureEpoch,
        ORCHESTRATION_FEDERATION_FLEET_SNAPSHOT_RUNTIME_CAPABILITY
      )
      observedCapabilityEpoch = known?.runtimeEpoch ?? captureEpoch
      if (known?.supported === false) {
        if (observedCapabilityEpoch) {
          projectFleetRuntimeEpochs(args.db, observationFences, observedCapabilityEpoch)
        }
        return { observations: [], error: error('capability_unsupported') }
      }
      const snapshotRemainingMs = deadline - Date.now()
      if (snapshotRemainingMs <= 0) {
        return { observations: [], error: error('home_budget_exhausted') }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callOrchestrationWorkerServer returns the federationFleetSnapshot response shape.
      const snapshot = (await args.runtime.callOrchestrationWorkerServer(
        server.environmentId,
        'orchestration.federationFleetSnapshot',
        { dispatchIds, ...(args.includeModelWait ? { includeModelWait: true } : {}) },
        Math.min(timeoutMs, snapshotRemainingMs),
        undefined,
        { expectedEnvironmentPairingRevision: server.pairingRevision }
      )) as {
        runtimeEpoch: string
        items: { dispatchId: string; observation: FederatedFleetObservation }[]
      }
      cache.remember(
        first.peer_fingerprint,
        snapshot.runtimeEpoch,
        ORCHESTRATION_FEDERATION_FLEET_SNAPSHOT_RUNTIME_CAPABILITY,
        true,
        observedCapabilityEpoch
      )
      const projectedDispatches = projectFleetRuntimeEpochs(
        args.db,
        observationFences,
        snapshot.runtimeEpoch,
        new Set(
          snapshot.items.filter((item) => item.observation.released).map((item) => item.dispatchId)
        )
      )
      const expected = new Set(dispatchIds)
      return {
        observations: snapshot.items
          .filter(
            (item) => expected.has(item.dispatchId) && projectedDispatches.has(item.dispatchId)
          )
          .map((item) =>
            item.observation.exactWorker
              ? item
              : {
                  ...item,
                  observation: { ...item.observation, status: 'unverifiable' as const }
                }
          ),
        error: null
      }
    } catch (caught) {
      if (caught instanceof OrchestrationError && caught.code === 'method_not_found') {
        cache.remember(
          first.peer_fingerprint,
          observedCapabilityEpoch ?? captureEpoch ?? 'unknown',
          ORCHESTRATION_FEDERATION_FLEET_SNAPSHOT_RUNTIME_CAPABILITY,
          false
        )
        if (observedCapabilityEpoch) {
          projectFleetRuntimeEpochs(args.db, observationFences, observedCapabilityEpoch)
        }
        return { observations: [], error: error('capability_unsupported') }
      }
      return {
        observations: [],
        error: error(
          caught instanceof OrchestrationError && caught.code === 'peer_changed'
            ? 'peer_changed'
            : 'host_unavailable'
        )
      }
    }
  })
  const observations = new Map<string, FederatedFleetObservation>()
  const errors: FederatedFleetHostError[] = []
  const hosts = new Map<string, string>()
  const homeAutoReleases = new Map<string, string>()
  for (const group of groups) {
    for (const dispatch of group.dispatches) {
      hosts.set(dispatch.dispatch_id, group.environmentId)
      const homeAutoReleaseAt = liveFederatedHomeAutoReleaseAt(dispatch)
      if (homeAutoReleaseAt) {
        homeAutoReleases.set(dispatch.dispatch_id, homeAutoReleaseAt)
      }
    }
  }
  for (const result of results) {
    for (const item of result.observations) {
      observations.set(item.dispatchId, item.observation)
    }
    if (result.error) {
      errors.push(result.error)
    }
  }
  return { observations, errors, hosts, homeAutoReleases }
}

function projectFleetRuntimeEpochs(
  db: OrchestrationDb,
  fences: Map<
    string,
    NonNullable<ReturnType<OrchestrationDb['captureFederatedDispatchObservationFence']>>
  >,
  runtimeEpoch: string,
  releasedDispatchIds: ReadonlySet<string> = new Set()
): Set<string> {
  const projectedDispatches = new Set<string>()
  for (const [dispatchId, fence] of fences) {
    if (
      db.projectFederatedDispatchObservation(fence, () => {
        db.updateFederatedDispatchRuntimeEpoch(dispatchId, runtimeEpoch)
        if (releasedDispatchIds.has(dispatchId)) {
          applyConfirmedFederatedReleaseHomeProjection(db, dispatchId)
        }
      })
    ) {
      projectedDispatches.add(dispatchId)
    }
  }
  return projectedDispatches
}

export function applyFederatedFleetObservations(
  fleet: OrchestrationFleetPage,
  federated: Omit<Awaited<ReturnType<typeof readFederatedFleetSnapshots>>, 'homeAutoReleases'> & {
    homeAutoReleases?: ReadonlyMap<string, string>
  },
  durable: ReadonlyMap<string, FleetDurableWorker>,
  observedAt = Date.now()
): void {
  const unavailableDispatches = new Map(
    federated.errors.flatMap((error) =>
      error.dispatchIds.map(
        (dispatchId) => [dispatchId, unavailableLivenessReason(error.code)] as const
      )
    )
  )
  for (const worker of fleet.workers) {
    const hostId = federated.hosts.get(worker.dispatchId)
    if (hostId) {
      worker.host = { kind: 'remote', id: hostId }
    }
    const observation = federated.observations.get(worker.dispatchId)
    if (!observation) {
      const unavailableReason = unavailableDispatches.get(worker.dispatchId)
      if (unavailableReason) {
        if (worker.liveness.verdict === 'exited') {
          continue
        }
        worker.liveness = { verdict: 'unverifiable', reason: unavailableReason }
        worker.evidence.liveStatus = 'unavailable'
        worker.evidence.lastObservedAt = null
        delete worker.stage.modelWait
        refreshFleetWorkerVerdict(worker, durable)
      }
      continue
    }
    if (worker.liveness.verdict === 'exited' && observation.status !== 'exited') {
      continue
    }
    worker.liveness =
      observation.status === 'live'
        ? { verdict: 'live', observedAt, source: 'execution_host' }
        : observation.status === 'exited'
          ? { verdict: 'exited', source: 'execution_host' }
          : { verdict: 'unverifiable', reason: hostReportedReason(observation.reason) }
    worker.evidence.liveStatus = observation.status === 'live' ? 'fresh' : 'unavailable'
    worker.evidence.lastObservedAt = observation.status === 'unverifiable' ? null : observedAt
    if (observation.status === 'live' && observation.modelWait) {
      worker.stage.modelWait = observation.modelWait
    } else {
      delete worker.stage.modelWait
    }
    refreshFleetWorkerVerdict(worker, durable)
  }
  for (const worker of fleet.workers) {
    // An older host reports no deadline; the home keeps one for it instead.
    const autoReleaseAt =
      federated.observations.get(worker.dispatchId)?.autoReleaseAt ??
      federated.homeAutoReleases?.get(worker.dispatchId)
    if (autoReleaseAt) {
      worker.autoReleaseAt = autoReleaseAt
      worker.nextAction = { kind: 'none', argv: [] }
    }
    worker.nextAction = withFailedDispatchInspection(worker)
  }
}

export function refreshFleetWorkerVerdict(
  worker: OrchestrationFleetPage['workers'][number],
  durable: ReadonlyMap<string, FleetDurableWorker>
): void {
  refreshOrchestrationFleetLivenessAttention(worker)
  const row = durable.get(worker.dispatchId)
  if (row) {
    worker.nextAction = projectFleetNextAction(row, worker.liveness)
  }
}

/** Every code but the transport one names a host that answered, so each keeps its own reason. */
function unavailableLivenessReason(
  code: FederatedFleetHostError['code']
): 'home_budget_exhausted' | 'peer_changed' | 'capability_unsupported' | 'host_unavailable' {
  return code === 'host_unavailable' ? 'host_unavailable' : code
}

const HOST_REPORTED_REASONS = new Set([
  'missing_status',
  'stale_status',
  'future_status',
  'restored_unconfirmed'
])

/** The host answered; contact was never lost, so never relabel its verdict as host_unavailable. */
function hostReportedReason(
  reason: string | undefined
):
  | 'host_indeterminate'
  | 'missing_status'
  | 'stale_status'
  | 'future_status'
  | 'restored_unconfirmed' {
  return reason && HOST_REPORTED_REASONS.has(reason)
    ? (reason as 'missing_status' | 'stale_status' | 'future_status' | 'restored_unconfirmed')
    : 'host_indeterminate'
}
