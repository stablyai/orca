import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RecordedAttachment } from '../db/worker-dispatch/worker-attachment-store'
import { recordWorkNeeds } from '../db/hosts/host-work-needs-store'
import {
  COORDINATOR_HOST_ID,
  effectiveMaxWorkers,
  type WorkWeight
} from '../../../../shared/orchestration/hosts/host-registry-contract'
import { roomRefusal } from '../../../../shared/orchestration/hosts/host-placement'
import {
  capabilityRefusal,
  fleetRoleRefusal
} from '../../../../shared/orchestration/hosts/host-fleet-role-contract'
import type { PlacementExplanation } from '../../../../shared/orchestration/hosts/host-placement-explain'
import {
  fitSummary,
  unmeteredRefusal
} from '../../../../shared/orchestration/hosts/host-resource-fit'
import type { WorkNeeds } from '../../../../shared/orchestration/hosts/host-resources-contract'
import { HOST_RESOURCES_MAX_AGE_MS } from './host-facts'
import { listRegisteredHosts } from './host-registry'
import { holdHost, serializedPlacement } from './host-placement-holds'
import { placeWithWait } from './host-placement-wait'
import { withHostFits, withInFlight } from './host-fit-inputs'
import { placementRefused } from './host-pool-placement'
import { projectLimitRefusal } from './project-worker-limit'
import { isPoolPodClosing } from '../worker-join/pool-manager/pool-pod-closing'

type Values = Record<string, unknown>

/** The params to run the start with, and the hold on its host to drop once the start settled.
 *  note: what placement did to find room (woke or made a pool member), for the caller.
 *  key: the request key its needs were recorded under, to link them to the Dispatch it becomes. */
export type PlacedStart = {
  values: Values
  release: () => void
  note?: string
  explanation?: PlacementExplanation
  key?: string
  /** An attached start (--with): what to record once its Dispatch exists. */
  attach?: Omit<RecordedAttachment, 'dispatchId'>
}

/** The start's params for a host: placement inputs gone, `on` gone for this coordinator, else the server's ID. */
export function paramsFor(values: Values, environmentId: string): Values {
  const {
    on: _on,
    weight: _weight,
    queueMs: _queueMs,
    profile: _profile,
    ramMib: _ramMib,
    diskMib: _diskMib,
    needs: _needs,
    prefer: _prefer,
    ...rest
  } = values
  return environmentId === COORDINATOR_HOST_ID ? rest : { ...rest, on: environmentId }
}

export type NamedPlacement = {
  environmentId: string
  name: string
  weight: WorkWeight
  needs: WorkNeeds
  key: string | undefined
  waitMs: number
  projectKeys: readonly string[]
}

/**
 * A start named to one host (`--on <host>` or `--on local`) still needs room there: its worker cap,
 * the owner's worker budget and its live free RAM and disk, decided in the same serialized step
 * as selector placements and held until the start settled. Its lease is not judged here (named
 * starts keep going the way they always did); only room is.
 */
export async function placeOnNamedHost(
  runtime: OrcaRuntimeService,
  target: NamedPlacement
): Promise<{ release: () => void; explanation: PlacementExplanation }> {
  const db = runtime.getOrchestrationDb()
  const attempt = () =>
    serializedPlacement(async () => {
      const projectFull = projectLimitRefusal(db, target.projectKeys)
      if (projectFull) {
        throw placementRefused(`${projectFull}.`, undefined, true)
      }
      const hosts = await listRegisteredHosts(runtime, {
        refresh: 'stale',
        maxAgeMs: HOST_RESOURCES_MAX_AGE_MS,
        only: target.environmentId
      })
      const own = hosts.filter((h) => h.environmentId === target.environmentId)
      const [host] = withInFlight(db, withHostFits(db, own, {}))
      // The owner's drain stops work named straight to the host too; waiting would not help.
      if (host?.draining) {
        throw placementRefused(`${target.name} is draining.`)
      }
      if (isPoolPodClosing(target.environmentId)) {
        throw placementRefused(`${target.name} is an on-demand pod being removed or cleaned.`)
      }
      const notHere = host
        ? (fleetRoleRefusal(host) ??
          unmeteredRefusal(host, host.fit) ??
          capabilityRefusal(host, target.needs.capabilities))
        : null
      if (notHere) {
        throw placementRefused(`${target.name} ${notHere}.`)
      }
      const why = host
        ? roomRefusal(host, {
            needs: target.needs,
            reportsNotBefore: Date.now() - HOST_RESOURCES_MAX_AGE_MS
          })
        : null
      if (why) {
        throw placementRefused(`${target.name} ${why}.`, undefined, true)
      }
      const explanation: PlacementExplanation = {
        on: target.name,
        needs: target.needs,
        chosen: {
          environmentId: target.environmentId,
          name: target.name,
          why: host
            ? `named; ${fitSummary(host.fit, target.needs, host.load, effectiveMaxWorkers(host))}`
            : 'named'
        },
        others: []
      }
      if (target.key) {
        recordWorkNeeds(
          db,
          target.key,
          {
            environmentId: target.environmentId,
            weight: target.weight,
            needs: target.needs,
            projectKeys: target.projectKeys
          },
          explanation
        )
      }
      return {
        release: holdHost(target.environmentId, {
          key: target.key,
          needs: target.needs,
          projectKeys: target.projectKeys
        }),
        explanation
      }
    })
  return placeWithWait(target.key, target.waitMs, attempt)
}
