import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { listRegisteredHosts } from '../../../../../orchestration/hosts/host-registry'
import { withHostFits } from '../../../../../orchestration/hosts/host-fit-inputs'
import {
  COORDINATOR_HOST_ID,
  effectiveMaxWorkers
} from '#shared/orchestration/hosts/host-registry-contract'
import { fleetRoleRefusal } from '#shared/orchestration/hosts/host-fleet-role-contract'
import { hostFullReason, ramLeftMib } from '#shared/orchestration/hosts/host-resource-fit'
import { UNRECORDED_WORK_NEEDS } from '#shared/orchestration/hosts/host-resources-contract'
import type { PlacementCandidate } from '#shared/orchestration/hosts/host-placement'
import type {
  WorkerMoveTarget,
  WorkerTargetBlock
} from '#shared/orchestration/fleet-dashboard/worker-move-targets'
import { MOVE_TO_HERE } from './worker-move-plan'
import { listHostPools } from '../../../../../orchestration/db/hosts/host-pool-store'
import { listJoinablePools } from '../../../../../orchestration/db/hosts/joinable-pool-store'

function blockOf(host: PlacementCandidate): WorkerTargetBlock | null {
  if (host.leaseState !== null && host.leaseState !== 'live') {
    return 'away'
  }
  if (host.draining) {
    return 'draining'
  }
  return host.fit && hostFullReason(host, host.fit, UNRECORDED_WORK_NEEDS) ? 'full' : null
}

/** The agent CLIs on this computer; null when it cannot tell. */
async function ownAgents(runtime: OrcaRuntimeService): Promise<string[] | null> {
  const { detectInstalledAgentsWithShellPathHydration } =
    await import('../../../../../../preflight/installed-agent-detection')
  const { hostDetectionOptions } = await import('../../../preflight/preflight')
  return detectInstalledAgentsWithShellPathHydration(
    undefined,
    hostDetectionOptions(runtime)
  ).catch(() => null)
}

/** This coordinator and every paired server, each with whether it takes workers (a remote host
 *  does not), its trust, free RAM, agents, load and what blocks a new worker there; chat moves use
 *  them all, worker moves and starts the workers. */
export async function listWorkerMoveTargets(
  runtime: OrcaRuntimeService,
  /** Detect this computer's agent CLIs: only a start's picker lists them. */
  options: { agentsHere?: boolean } = {}
): Promise<WorkerMoveTarget[]> {
  const [servers, hosts, here] = await Promise.all([
    runtime.parts.orchestration.listOrchestrationWorkerServers().catch(() => []),
    listRegisteredHosts(runtime, { refresh: 'never' }).catch(() => []),
    options.agentsHere ? ownAgents(runtime) : null
  ])
  const known = new Map(
    withHostFits(runtime.parts.orchestration.getOrchestrationDb(), hosts, {}).map((h) => [
      h.environmentId,
      h
    ])
  )
  const view = (id: string, name: string | null, environmentId: string): WorkerMoveTarget => {
    const host = known.get(environmentId)
    const agents = environmentId === COORDINATOR_HOST_ID ? here : (host?.facts?.agents ?? null)
    if (!host) {
      return { id, name, agents }
    }
    return {
      id,
      name,
      worker: fleetRoleRefusal(host) === null,
      trust: host.trust,
      ramLeftMib: host.fit ? ramLeftMib(host.fit) : null,
      agents,
      load: host.load,
      cap: effectiveMaxWorkers(host),
      blocked: blockOf(host),
      pool: host.labels.pool ?? null
    }
  }
  return [
    view(MOVE_TO_HERE, null, COORDINATOR_HOST_ID),
    ...servers.map((server) => view(server.environmentId, server.name, server.environmentId))
  ]
}

/** With the worker fleet off a new worker starts only here: this computer and its agents. */
export async function listOwnStartTarget(runtime: OrcaRuntimeService): Promise<WorkerMoveTarget> {
  return { id: MOVE_TO_HERE, name: null, agents: await ownAgents(runtime) }
}

/** The pools a new worker can start in (`--on pool=<name>`): declared and joinable, by name. */
export function listWorkerStartPools(runtime: {
  parts: { orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'> }
}): string[] {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const names = [...listHostPools(db), ...listJoinablePools(db)].map((pool) => pool.name)
  return [...new Set(names)].toSorted((a, b) => a.localeCompare(b))
}
