import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { removeEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { drainHost } from '../fleet-dashboard/fleet-host-drain'
import { fleetHostId, type FleetActionContext } from '../fleet-dashboard/fleet-owner-gate'
import { OrchestrationError } from '../orchestration-error'
import { activePoolMembers, getJoinedWorker, retireJoinedWorker } from './joined-worker-store'
import { coordinatorWorkerTunnels } from './coordinator-worker-tunnels-instance'

export type JoinedWorkerRemoval =
  | { environmentId: string; removed: true }
  | { environmentId: string; removed: false; draining: true; remaining: number }

/** Retires a joined worker: its installation never joins again, its pairing and tunnel go.
 *  Nothing new is placed there from now on (it is drained first). */
export async function retireJoinedHost(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb'>,
  environmentId: string
): Promise<void> {
  const worker = getJoinedWorker(runtime.getOrchestrationDb(), environmentId)
  retireJoinedWorker(runtime.getOrchestrationDb(), environmentId)
  if (worker) {
    coordinatorWorkerTunnels()?.disconnect(worker.tunnelId)
  }
  await removeEnvironment(getAppEnvironment().getPath('userData'), environmentId).catch(
    (error: unknown) =>
      console.warn(
        '[worker-join] could not remove the paired server:',
        error instanceof Error ? error.message : error
      )
  )
}

/** Drains the worker; once nothing runs there, retires it. Call again after a drain to finish. */
export async function removeJoinedWorker(
  runtime: OrcaRuntimeService,
  params: { host: string },
  ctx: FleetActionContext
): Promise<JoinedWorkerRemoval> {
  const environmentId = await fleetHostId(runtime, params.host)
  const worker = getJoinedWorker(runtime.getOrchestrationDb(), environmentId)
  if (!worker || worker.state !== 'joined') {
    throw new OrchestrationError(
      'not_found',
      `${params.host} is not a joined worker of this coordinator. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  const drain = await drainHost(runtime, { host: environmentId }, ctx)
  const remaining = drain.plan.length + drain.jobs.length
  if (remaining > 0) {
    return { environmentId, removed: false, draining: true, remaining }
  }
  await retireJoinedHost(runtime, environmentId)
  return { environmentId, removed: true }
}

/** A deleted pool's members: each is retired (its work is moved by the pool admin first). */
export async function retirePoolMembers(
  runtime: OrcaRuntimeService,
  pool: string
): Promise<number> {
  const members = activePoolMembers(runtime.getOrchestrationDb(), pool)
  for (const member of members) {
    await retireJoinedHost(runtime, member.environmentId)
  }
  return members.length
}
