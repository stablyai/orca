import type { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationError } from '../orchestration-error'
import type { HostSelector } from '../../../../shared/orchestration/hosts/host-selector'
import {
  placeOnHosts,
  type PlacementRequest
} from '../../../../shared/orchestration/hosts/host-placement'
import { LOGIN_REPORTING_AGENTS } from '../../../../shared/orchestration/hosts/host-agent-fit'
import type { WorkWeight } from '../../../../shared/orchestration/hosts/host-registry-contract'
import { growPool, selectorPool } from './pools/host-pool-growth'
import { hostFactsAreFresh } from './host-facts'
import { listRegisteredHosts } from './host-registry'
import { withHostFits, type WorkLocality } from './host-fit-inputs'
import { workNeeds } from '../../../../shared/orchestration/hosts/host-resources-contract'
import type { StartSizeSource } from '../../../../shared/orchestration/worker-join/pool-on-demand-settings'
import {
  askOnDemandPod,
  selectorOnDemandPool
} from '../worker-join/pool-manager/on-demand-pool-placement'

/** waitPool: the pool was full; waitRoom: hosts lacked room only. Either way a start allowed to
 *  wait may get room later. */
export function placementRefused(
  message: string,
  waitPool?: string,
  waitRoom?: boolean
): OrchestrationError {
  return new OrchestrationError('placement_refused', `${message} No effects were applied.`, {
    effectsApplied: false,
    ...(waitPool ? { waitPool } : {}),
    ...(waitRoom ? { waitRoom: true } : {})
  })
}

/**
 * A member the pool just woke or made goes through the same checks as any host (the whole
 * selector, weight, agent fit, needs and the work's own predicate), asked about itself now; why
 * not, or null when it fits. Its lease may not exist yet, so only an answered probe counts as live.
 */
async function grownHostFits(
  runtime: OrcaRuntimeService,
  environmentId: string,
  request: PlacementRequest,
  locality: WorkLocality,
  accepts: ((environmentId: string) => Promise<boolean>) | undefined
): Promise<string | null> {
  const needsLogins = !!request.agent && LOGIN_REPORTING_AGENTS.includes(request.agent)
  const hosts = await listRegisteredHosts(runtime, {
    refresh: 'always',
    logins: needsLogins,
    only: environmentId
  })
  const host = hosts.find((h) => h.environmentId === environmentId)
  if (!host) {
    return 'it is not paired here'
  }
  // Asked just now (its probe would have failed otherwise): a lease not yet back from the pool's own
  // "away" is not a refusal; any other lease state is.
  const answered = host.probeError === null && hostFactsAreFresh(host.facts, Date.now())
  const leaseState =
    answered && (host.leaseState === null || host.leaseState === 'away') ? 'live' : host.leaseState
  if (!answered) {
    return 'it did not answer after it was started'
  }
  const [fitted] = withHostFits(runtime.getOrchestrationDb(), [{ ...host, leaseState }], locality)
  const verdict = placeOnHosts([fitted], request)
  if (!verdict.ok) {
    return verdict.reason
  }
  return !accepts || (await accepts(environmentId)) ? null : 'it lacks what this work needs'
}

/**
 * When no live host fits a `pool=<name>` selector, the pool makes room (wakes or creates a
 * member); any other selector, or a pool that cannot, refuses with every reason.
 */
export async function growForSelector(
  runtime: OrcaRuntimeService,
  selector: HostSelector,
  weight: WorkWeight,
  refusal: string | null,
  /** Every matching host lacked room only: a start may wait for it. */
  roomOnly: boolean,
  request: PlacementRequest,
  locality: WorkLocality,
  accepts: ((environmentId: string) => Promise<boolean>) | undefined,
  /** key: the start's one demand across its retries. */
  start: { key: string; sizeSource?: StartSizeSource }
): Promise<{ environmentId: string; note: string }> {
  const why = refusal ?? 'No matching host has what this work needs.'
  const onDemand = selectorOnDemandPool(runtime, selector)
  if (onDemand) {
    // The pod joins later; the start waits for it like for a full pool, and takes it then.
    const asked = askOnDemandPod(
      onDemand,
      weight,
      request.needs ?? workNeeds({ weight }),
      start.sizeSource ?? {},
      start.key
    )
    throw asked.ok
      ? placementRefused(asked.message, onDemand.name)
      : placementRefused(`${why} ${asked.reason}`)
  }
  const pool = selectorPool(runtime, selector)
  if (!pool) {
    throw placementRefused(why, undefined, roomOnly)
  }
  if (!pool.accepts.includes(weight)) {
    throw placementRefused(`${why} Pool ${pool.name} does not take ${weight} work.`)
  }
  const needs = request.needs ?? workNeeds({ weight })
  const grown = await growPool(runtime, pool, weight, needs)
  if (!grown.ok) {
    throw placementRefused(`${why} ${grown.reason}`, grown.full ? pool.name : undefined)
  }
  const misfit = await grownHostFits(runtime, grown.environmentId, request, locality, accepts)
  if (misfit) {
    throw placementRefused(`${why} The pool's new member does not fit either: ${misfit}`)
  }
  return { environmentId: grown.environmentId, note: grown.note }
}
