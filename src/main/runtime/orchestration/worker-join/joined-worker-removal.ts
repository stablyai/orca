import type { OrcaRuntimeService } from '../../orca-runtime'
import { drainHost } from '../fleet-dashboard/fleet-host-drain'
import { fleetHostId, type FleetActionContext } from '../fleet-dashboard/fleet-owner-gate'
import { OrchestrationError } from '../orchestration-error'
import {
  activePoolMembers,
  getJoinedWorker,
  removalRetiresInstallation
} from './joined-worker-store'
import { retireFleetHost } from '../hosts/fleet-host-retirement'
import { retireGoneMember } from '../hosts/orphaned-joined-hosts'

export type JoinedWorkerRemoval =
  | { environmentId: string; removed: true }
  | { environmentId: string; removed: false; draining: true; remaining: number }

/** Drains the worker; once nothing runs there, retires it. Call again after a drain to finish. */
export async function removeJoinedWorker(
  runtime: OrcaRuntimeService,
  params: { host: string },
  ctx: FleetActionContext
): Promise<JoinedWorkerRemoval> {
  const environmentId = await fleetHostId(runtime, params.host)
  const worker = getJoinedWorker(runtime.parts.orchestration.getOrchestrationDb(), environmentId)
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
  // An on-demand pod joins only with its pool's one-time pod token: its installation stays free.
  await retireFleetHost(runtime, environmentId, {
    reason: 'owner',
    revokeInstallation: removalRetiresInstallation(
      runtime.parts.orchestration.getOrchestrationDb(),
      worker
    ),
    joined: worker
  })
  return { environmentId, removed: true }
}

/** A deleted pool's members: each is retired (its work is moved by the pool admin first). Its
 *  installations stay free: the pool's links are revoked with it, so none joins it again. */
export async function retirePoolMembers(
  runtime: OrcaRuntimeService,
  pool: string
): Promise<number> {
  const members = activePoolMembers(runtime.parts.orchestration.getOrchestrationDb(), pool)
  for (const member of members) {
    await retireGoneMember(runtime, member.environmentId, 'pool-removed')
  }
  return members.length
}
