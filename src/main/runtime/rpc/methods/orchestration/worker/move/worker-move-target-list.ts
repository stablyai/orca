import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { listRegisteredHosts } from '../../../../../orchestration/hosts/host-registry'
import { withHostFits } from '../../../../../orchestration/hosts/host-fit-inputs'
import { COORDINATOR_HOST_ID } from '../../../../../../../shared/orchestration/hosts/host-registry-contract'
import { fleetRoleRefusal } from '../../../../../../../shared/orchestration/hosts/host-fleet-role-contract'
import { ramLeftMib } from '../../../../../../../shared/orchestration/hosts/host-resource-fit'
import type { WorkerMoveTarget } from '../../../../../../../shared/orchestration/fleet-dashboard/worker-move-targets'
import { MOVE_TO_HERE } from './worker-move-plan'

/** This coordinator and every paired server, each with whether it takes workers (a remote host
 *  does not), its trust and its free RAM; chat moves use them all, worker moves the workers. */
export async function listWorkerMoveTargets(
  runtime: OrcaRuntimeService
): Promise<WorkerMoveTarget[]> {
  const servers = await runtime.listOrchestrationWorkerServers().catch(() => [])
  const hosts = await listRegisteredHosts(runtime, { refresh: 'never' }).catch(() => [])
  const known = new Map(
    withHostFits(runtime.getOrchestrationDb(), hosts, {}).map((h) => [h.environmentId, h])
  )
  const view = (id: string, name: string | null, environmentId: string): WorkerMoveTarget => {
    const host = known.get(environmentId)
    if (!host) {
      return { id, name }
    }
    return {
      id,
      name,
      worker: fleetRoleRefusal(host) === null,
      trust: host.trust,
      ramLeftMib: host.fit ? ramLeftMib(host.fit) : null
    }
  }
  return [
    view(MOVE_TO_HERE, null, COORDINATOR_HOST_ID),
    ...servers.map((server) => view(server.environmentId, server.name, server.environmentId))
  ]
}
