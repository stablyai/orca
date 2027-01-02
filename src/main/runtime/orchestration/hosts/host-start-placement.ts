import type { OrcaRuntimeService } from '../../orca-runtime'
import { claimHostPlacement, type HostPlacementPin } from '../db/hosts/host-placement-store'
import { recordWorkNeeds } from '../db/hosts/host-work-needs-store'
import {
  COORDINATOR_HOST_ID,
  type WorkWeight
} from '#shared/orchestration/hosts/host-registry-contract'
import { formatHostSelector, type HostSelector } from '#shared/orchestration/hosts/host-selector'
import {
  placeOnHosts,
  type PlacementCandidate,
  type PlacementVerdict
} from '#shared/orchestration/hosts/host-placement'
import {
  explainPlacement,
  type PlacementExplanation
} from '#shared/orchestration/hosts/host-placement-explain'
import type { WorkNeeds } from '#shared/orchestration/hosts/host-resources-contract'
import { placeWithWait } from './host-placement-wait'
import { HOST_RESOURCES_MAX_AGE_MS } from './host-facts'
import { reportsLogins } from '#shared/orchestration/hosts/host-agent-fit'
import { listRegisteredHosts } from './host-registry'
import { readLocalLogins } from './host-logins'
import { holdHost, serializedPlacement } from './host-placement-holds'
import { withHostFits, withInFlight, type WorkLocality } from './host-fit-inputs'
import { growForSelector, placementRefused } from './host-pool-placement'
import { settlePoolDemand } from '../worker-join/pool-manager/on-demand-pool-controller'
import { isPoolPodClosing } from '../worker-join/pool-manager/pool-pod-closing'
import { randomUUID } from 'node:crypto'
import type { StartSizeSource } from '#shared/orchestration/worker-join/pool-on-demand-settings'
import { projectLimitRefusal } from './project-worker-limit'
import { coordinatorGatewayLends } from './host-start-target'

/** When a spread plan's host was not taken: which it was and why not, so plan and reality compare. */
function planDrift(
  verdict: PlacementVerdict,
  prefer: string | undefined,
  placedOn: string
): string | null {
  if (!prefer || prefer === placedOn) {
    return null
  }
  const planned = verdict.considered.find((c) => c.environmentId === prefer)
  const why =
    planned?.refusal ?? (planned ? 'the work could not run there' : 'it is no longer listed')
  return `Planned on ${planned?.name ?? prefer}, placed elsewhere: ${why}.`
}

/** The preferred host first (a spread plan's pick, still re-checked here), then the rest in order. */
function preferFirst(ordered: PlacementCandidate[], prefer: string | undefined) {
  const preferred = prefer ? ordered.find((h) => h.environmentId === prefer) : undefined
  return preferred ? [preferred, ...ordered.filter((h) => h !== preferred)] : ordered
}

async function firstAccepted(
  ordered: readonly PlacementCandidate[],
  accepts: ((environmentId: string) => Promise<boolean>) | undefined
): Promise<PlacementCandidate | undefined> {
  for (const host of ordered) {
    if (!accepts || (await accepts(host.environmentId))) {
      return host
    }
  }
  return undefined
}

/** The hosts re-read inside the serialized step (stale reports asked again), keeping the logins
 *  asked for before it. */
async function refreshedInStep(
  runtime: OrcaRuntimeService,
  before: readonly PlacementCandidate[]
): Promise<PlacementCandidate[]> {
  const logins = new Map(before.map((h) => [h.environmentId, h.logins]))
  const now = await listRegisteredHosts(runtime, {
    refresh: 'stale',
    maxAgeMs: HOST_RESOURCES_MAX_AGE_MS
  })
  return now.map((h) => ({ ...h, logins: logins.get(h.environmentId) ?? h.logins }))
}

export type SelectorPlacement = {
  selector: HostSelector
  weight: WorkWeight
  needs: WorkNeeds
  locality: WorkLocality
  agent: string | null
  /** The request's key: a retry finds its host, and the needs are recorded under it. */
  key: string | undefined
  /** Whether the work can run on this host at all (e.g. its worktree is there); all hosts when absent. */
  accepts?: (environmentId: string) => Promise<boolean>
  /** How long a start may wait for room in a full pool; 0 refuses at once. */
  waitMs?: number
  /** A host a spread plan picked; taken when it still fits, else the next best. */
  prefer?: string
  /** The project keys a per-project worker limit counts the start under. */
  projectKeys?: readonly string[]
  /** The agent runs on one of this coordinator's accounts (--account given). */
  viaCoordinatorAccount?: boolean
  /** Which needs the start set itself (sizes an on-demand pool's pod). */
  sizeSource?: StartSizeSource
}

export type SelectorPlaced = {
  pin: HostPlacementPin
  release: () => void
  note?: string
  explanation: PlacementExplanation
}

/**
 * One serialized step decides each start: fresh facts, the needs of every start in flight and
 * running there, then filter and score (arch §8.9). The host taken holds the start's needs until
 * it settled, and its needs and reasons are recorded under the request key.
 */
export async function placeBySelector(
  runtime: OrcaRuntimeService,
  placement: SelectorPlacement
): Promise<SelectorPlaced> {
  const { selector, weight, needs, agent, key, accepts } = placement
  // One on-demand pod request per start, across its placement retries (a start may have no key).
  const demandKey = key ?? randomUUID()
  const needsLogins = reportsLogins(agent)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const on = formatHostSelector(selector)
  const attempt = async () => {
    const [hosts, coordinatorLogins] = await Promise.all([
      listRegisteredHosts(runtime, {
        refresh: 'stale',
        logins: needsLogins,
        maxAgeMs: HOST_RESOURCES_MAX_AGE_MS
      }),
      needsLogins ? readLocalLogins() : Promise.resolve(null)
    ])
    return serializedPlacement(async () => {
      const projectFull = projectLimitRefusal(db, placement.projectKeys ?? [])
      if (projectFull) {
        throw placementRefused(`${projectFull}.`, undefined, true)
      }
      // Waiting for the step may have aged the reports: ask again any host whose report is old.
      const fresh = (await refreshedInStep(runtime, hosts)).map((host) =>
        isPoolPodClosing(host.environmentId) ? { ...host, closing: true } : host
      )
      const request = {
        selector,
        weight,
        needs,
        agent,
        coordinatorLogins,
        viaCoordinatorAccount: placement.viaCoordinatorAccount === true,
        gatewayLends: coordinatorGatewayLends(runtime),
        reportsNotBefore: Date.now() - HOST_RESOURCES_MAX_AGE_MS
      }
      const verdict = placeOnHosts(
        withInFlight(db, withHostFits(db, fresh, placement.locality)),
        request
      )
      const chosen = verdict.ok
        ? await firstAccepted(preferFirst(verdict.ordered, placement.prefer), accepts)
        : undefined
      const grown = chosen
        ? undefined
        : await growForSelector(
            runtime,
            selector,
            weight,
            verdict.ok ? null : verdict.reason,
            !verdict.ok && verdict.roomOnly === true,
            request,
            placement.locality,
            accepts,
            { key: demandKey, sizeSource: placement.sizeSource }
          )
      const environmentId = chosen?.environmentId ?? grown!.environmentId
      const pin: HostPlacementPin = {
        environmentId,
        peerFingerprint:
          environmentId === COORDINATOR_HOST_ID
            ? null
            : (await runtime.parts.orchestration.resolveOrchestrationWorkerServer(environmentId))
                .peerFingerprint
      }
      const placed = key ? claimHostPlacement(db, key, pin) : pin
      settlePoolDemand(demandKey)
      const notes = [
        planDrift(verdict, placement.prefer, environmentId),
        grown?.note,
        weight === 'heavy' && chosen?.heavyPod === true
          ? `Heavy work: ${chosen.name} is a heavy pod of its pool.`
          : null
      ].filter((n): n is string => !!n)
      const explanation = {
        ...explainPlacement(on, needs, verdict, chosen?.environmentId ?? null),
        ...(notes.length > 0 ? { note: notes.join(' ') } : {})
      }
      if (key) {
        recordWorkNeeds(
          db,
          key,
          {
            environmentId: placed.environmentId,
            weight,
            needs,
            projectKeys: placement.projectKeys
          },
          explanation
        )
      }
      const release = holdHost(placed.environmentId, {
        key,
        needs,
        projectKeys: placement.projectKeys
      })
      return { pin: placed, release, note: grown?.note, explanation }
    })
  }
  try {
    return await placeWithWait(key, placement.waitMs ?? 0, attempt)
  } catch (error) {
    settlePoolDemand(demandKey)
    throw error
  }
}
