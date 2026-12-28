import type { OrcaRuntimeService } from '../../orca-runtime'
import { endHostDrain, setDrainWorker, startHostDrain } from '../db/hosts/host-drain-store'
import { readServerLease } from '../db/federation/federation-lease-store'
import { COORDINATOR_HOST_ID } from '#shared/orchestration/hosts/host-registry-contract'
import { recordFleetEvent, noteFleetChanged } from './fleet-event-bus'
import { listFleetHostWorkers } from './fleet-host-workers'
import { drainTarget, runDrain } from './fleet-drain-runner'
import { isFleetDashboardOn } from './fleet-dashboard-switch'
import { fleetJobView } from './fleet-job-view'
import { listOpenHostJobs } from '../db/hosts/host-job-store'
import type { FleetHostJob } from '#shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { fleetHostId, requireFleetOwner, type FleetActionContext } from './fleet-owner-gate'

/** One worker's planned move: the host it would go to now, or why none fits. */
export type DrainPlanItem = {
  dispatchId: string
  title: string | null
  to: string | null
  why: string | null
}

/** jobs: command jobs still running there; a drain waits for them (they end on their own). */
export type HostDrainResult = {
  environmentId: string
  started: boolean
  plan: DrainPlanItem[]
  jobs: FleetHostJob[]
}

async function planDrain(runtime: OrcaRuntimeService, environmentId: string) {
  const workers = listFleetHostWorkers(
    runtime.parts.orchestration.getOrchestrationDb(),
    environmentId
  )
  return Promise.all(
    workers.map(async (worker) => {
      const to = await drainTarget(runtime, environmentId, worker.dispatchId, worker.taskId)
      return {
        dispatchId: worker.dispatchId,
        taskId: worker.taskId,
        title: worker.title,
        to,
        why: to ? null : 'no other live host fits it now'
      }
    })
  )
}

/** Stops new work going to a host and moves its workers away, each at its next turn end.
 *  `dryRun` only returns the plan. Runs on after this answers; undrain ends it. */
export async function drainHost(
  runtime: OrcaRuntimeService,
  params: { host: string; dryRun?: boolean },
  ctx: FleetActionContext
): Promise<HostDrainResult> {
  requireFleetOwner(ctx, 'Draining a host')
  const environmentId = await fleetHostId(runtime, params.host)
  const plan = await planDrain(runtime, environmentId)
  const view = plan.map(({ taskId: _taskId, ...item }) => item)
  if (params.dryRun) {
    return { environmentId, started: false, plan: view, jobs: openJobs(runtime, environmentId) }
  }
  const started = await beginHostDrain(runtime, environmentId, plan)
  return { environmentId, started, plan: view, jobs: openJobs(runtime, environmentId) }
}

/** Starts the drain the caller already decided on (the owner's Drain, or a host leaving the
 *  fleet); true when it was not draining yet. */
export async function beginHostDrain(
  runtime: OrcaRuntimeService,
  environmentId: string,
  planned?: readonly { dispatchId: string }[]
): Promise<boolean> {
  const plan = planned ?? (await planDrain(runtime, environmentId))
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const started = startHostDrain(db, environmentId)
  for (const item of plan) {
    setDrainWorker(db, environmentId, item.dispatchId, 'waiting_for_turn')
  }
  if (started) {
    recordFleetEvent(db, {
      kind: 'host_drain_started',
      environmentId,
      name: await hostName(runtime, environmentId),
      pool: null,
      dispatchId: null
    })
  }
  noteFleetChanged()
  void runDrain(runtime, environmentId)
  return started
}

/** Ends a drain: the host takes new work again; moves already done stay done. */
export async function undrainHost(
  runtime: OrcaRuntimeService,
  params: { host: string },
  ctx: FleetActionContext
): Promise<{ environmentId: string; ended: boolean }> {
  requireFleetOwner(ctx, 'Undraining a host')
  const environmentId = await fleetHostId(runtime, params.host)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const ended = endHostDrain(db, environmentId)
  if (ended && isFleetDashboardOn(runtime)) {
    recordFleetEvent(db, {
      kind: 'host_drain_ended',
      environmentId,
      name: await hostName(runtime, environmentId),
      pool: null,
      dispatchId: null
    })
    noteFleetChanged()
  }
  return { environmentId, ended }
}

/** The host's name for the log: its lease's name, else its pairing's (an idle host has no lease). */
async function hostName(runtime: OrcaRuntimeService, environmentId: string): Promise<string> {
  if (environmentId === COORDINATOR_HOST_ID) {
    return COORDINATOR_HOST_ID
  }
  const leased = readServerLease(
    runtime.parts.orchestration.getOrchestrationDb(),
    environmentId
  )?.environmentName
  if (leased) {
    return leased
  }
  const servers = await runtime.parts.orchestration.listOrchestrationWorkerServers().catch(() => [])
  return servers.find((server) => server.environmentId === environmentId)?.name ?? environmentId
}

function openJobs(runtime: OrcaRuntimeService, environmentId: string): FleetHostJob[] {
  return listOpenHostJobs(runtime.parts.orchestration.getOrchestrationDb())
    .filter((job) => job.environmentId === environmentId)
    .map(fleetJobView)
}
