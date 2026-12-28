import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { readServerLease } from '../../db/federation/federation-lease-store'
import type { OrchestrationEnvironmentTransport } from '../environment-transport'
import { commandEvidenceProvider } from './federation-lease-evidence'
import { evidenceNamePattern } from './federation-lease-providers'
import { FederationLeaseMonitor } from './federation-lease-monitor'
import { federationLeaseConfig } from './federation-lease-probe'
import {
  runtimeHostGatewayPause,
  runtimeHostWakeFreeze,
  stopRuntimeHostGatewayPause
} from '../wake/runtime-host-wake-freeze'
import { isWorkerFleetOn } from '../worker-fleet-switch'

type LeaseRuntime = {
  parts: { orchestration: { getOrchestrationDb(): OrchestrationDb } }
}

/** Starts liveness: leases on the servers running this Orca's work, the freeze of work remote homes
 *  run here after this host wakes, and the automatic resume of this Orca's lost work. */
export function ensureFederationLiveness(
  runtime: OrcaRuntimeService,
  transport: () => OrchestrationEnvironmentTransport | null | undefined
): void {
  // Off: `--on` work runs as before the fleet, with no leases, holds or automatic moves.
  if (!isWorkerFleetOn(runtime)) {
    return
  }
  runtimeFederationLeases(runtime, transport).ensure()
  runtimeHostWakeFreeze(runtime)
  runtimeHostGatewayPause(runtime)
  startWorkerAutoResume(runtime)
  void import('../../fleet-dashboard/queued-moves/queued-move-runner')
    .then((module) => module.resumeQueuedMoves(runtime))
    .catch((error: unknown) => console.warn('[fleet] queued moves did not resume', error))
}

const monitors = new WeakMap<LeaseRuntime, FederationLeaseMonitor>()

/** The runtime's one lease monitor, made on first use. */
export function runtimeFederationLeases(
  runtime: LeaseRuntime,
  transport: () => OrchestrationEnvironmentTransport | null | undefined
): FederationLeaseMonitor {
  let monitor = monitors.get(runtime)
  if (!monitor) {
    monitor = new FederationLeaseMonitor({
      db: () => runtime.parts.orchestration.getOrchestrationDb(),
      transport: () => transport() ?? null,
      evidence: commandEvidenceProvider(),
      evidenceNames: evidenceNamePattern(),
      config: federationLeaseConfig()
    })
    monitors.set(runtime, monitor)
  }
  return monitor
}

export function stopRuntimeFederationLeases(runtime: LeaseRuntime): void {
  monitors.get(runtime)?.stop()
}

/** The fleet was turned off: what ensureFederationLiveness started stops, as if it had never run.
 *  Wake holds stay: they fence work a home may already have replaced. */
export function stopFederationLiveness(runtime: OrcaRuntimeService): void {
  stopRuntimeFederationLeases(runtime)
  stopRuntimeHostGatewayPause(runtime)
  void import('../../../rpc/methods/orchestration/worker/move/worker-auto-resume')
    .then((module) => module.stopWorkerAutoResume(runtime))
    .catch((error: unknown) => console.warn('[orchestration] auto-resume did not stop', error))
}

/** Adds each listed worker's lease, when it runs on a paired server, so lists show suspect/lost/restarted. */
export function withDispatchLeases<T extends { workers: readonly { dispatchId: string }[] }>(
  monitor: Pick<FederationLeaseMonitor, 'getDispatchLease'>,
  page: T
): T {
  return {
    ...page,
    workers: page.workers.map((worker) => {
      const lease = monitor.getDispatchLease(worker.dispatchId)
      return lease
        ? {
            ...worker,
            lease: {
              state: lease.state,
              lastSeenAt: lease.lastSeenAt,
              reason: lease.reason,
              resolution: lease.resolution?.kind ?? null
            }
          }
        : worker
    })
  }
}

/** One row read, for per-request gates such as the credential gateway: a host is usable unless it left or was lost.
 *  A host with no lease (never watched) is usable. */
export function isServerUsable(runtime: LeaseRuntime, environmentId: string): boolean {
  try {
    const state = readServerLease(
      runtime.parts.orchestration.getOrchestrationDb(),
      environmentId
    )?.state
    return state !== 'left' && state !== 'lost'
  } catch {
    return false
  }
}

/** Move/resume's automatic resume of lost or restarted work, started once the leases run. */
export function startWorkerAutoResume(runtime: OrcaRuntimeService): void {
  void import('../../../rpc/methods/orchestration/worker/move/worker-auto-resume')
    .then((module) => module.ensureWorkerAutoResume(runtime))
    .catch((error: unknown) => console.warn('[orchestration] auto-resume did not start', error))
}
