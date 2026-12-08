import { COORDINATOR_HOST_ID } from '../../../../shared/orchestration/hosts/host-registry-contract'
import { placeOnHosts } from '../../../../shared/orchestration/hosts/host-placement'
import {
  HostSelectorError,
  parseHostSelector,
  type HostSelector
} from '../../../../shared/orchestration/hosts/host-selector'
import { LOGIN_REPORTING_AGENTS } from '../../../../shared/orchestration/hosts/host-agent-fit'
import { listRegisteredHosts, type HostRegistryRuntime } from './host-registry'
import { readLocalLogins } from './host-logins'
import { withInFlight } from './host-placement-holds'
import { withHostFits } from './host-fit-inputs'
import { HOST_RESOURCES_MAX_AGE_MS } from './host-facts'
import {
  WORK_PROFILES,
  workNeeds,
  type WorkNeeds
} from '../../../../shared/orchestration/hosts/host-resources-contract'

export type WorkerTargetRequest = {
  taskId?: string
  agent?: string
  /** The original --on; `any` when the work named none. */
  on?: string
  weight?: 'light' | 'heavy'
  /** Environment IDs never to use, e.g. the host the worker was lost on. */
  exclude?: string[]
  needs: 'start' | 'resume'
  /** What the work was recorded needing at its start; a resume asks for the same, not the weight's default. */
  profile?: string
  ramMib?: number
  diskMib?: number
}

/** The needs placement checks room for: the recorded ones when given, else the weight's. */
export function targetNeeds(request: WorkerTargetRequest): WorkNeeds {
  const weight = request.weight ?? 'heavy'
  const profile = WORK_PROFILES.find((p) => p === request.profile)
  return workNeeds({ weight, profile, ramMib: request.ramMib, diskMib: request.diskMib })
}

/** Ordered environment IDs, null for this coordinator; or why no host fits. */
export type WorkerTargetPick =
  | { ok: true; targets: (string | null)[] }
  | { ok: false; reason: string }

/**
 * Where a worker may be (re)started, best first, by the same filters as a placed start: live
 * hosts that accept the work's weight and have room, with the agent's CLI and a login of their own.
 */
export async function pickWorkerTarget(
  runtime: HostRegistryRuntime,
  request: WorkerTargetRequest
): Promise<WorkerTargetPick> {
  let selector: HostSelector
  try {
    selector = parseHostSelector(request.on ?? 'any')
  } catch (error) {
    if (error instanceof HostSelectorError) {
      return { ok: false, reason: error.message }
    }
    throw error
  }
  const agent = request.agent ?? null
  const needsLogins = !!agent && LOGIN_REPORTING_AGENTS.includes(agent)
  const [hosts, coordinatorLogins] = await Promise.all([
    listRegisteredHosts(runtime, {
      refresh: 'stale',
      logins: needsLogins,
      maxAgeMs: HOST_RESOURCES_MAX_AGE_MS
    }),
    needsLogins ? readLocalLogins() : Promise.resolve(null)
  ])
  const weight = request.weight ?? 'heavy'
  const verdict = placeOnHosts(
    withInFlight(withHostFits(runtime.getOrchestrationDb(), hosts, {})),
    {
      selector,
      weight,
      needs: targetNeeds(request),
      agent,
      coordinatorLogins,
      exclude: request.exclude
    }
  )
  return verdict.ok
    ? {
        ok: true,
        targets: verdict.ordered.map((host) =>
          host.environmentId === COORDINATOR_HOST_ID ? null : host.environmentId
        )
      }
    : verdict
}
