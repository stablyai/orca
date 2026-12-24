import { errorMessage } from '#shared/errors/error-message'
import { hostPoolRecipes, type PoolRuntime } from './host-pool-recipe-port'
import { getHostPool, listPoolMembers } from '../../db/hosts/host-pool-store'
import type { HostPool } from '../../../../../shared/orchestration/hosts/host-pool-contract'
import type { HostSelector } from '../../../../../shared/orchestration/hosts/host-selector'
import { activeMembers, createMember, resumeInFlight, resumeMember } from './host-pool-members'
import { armPoolSweep } from './host-pool-sweep'
import {
  parsePoolHeadroom,
  poolGrowthRefusal,
  sizeClassFor,
  type PoolHeadroom
} from '../../../../../shared/orchestration/hosts/host-pool-limits'
import type { WorkWeight } from '../../../../../shared/orchestration/hosts/host-registry-contract'
import {
  formatMib,
  type WorkNeeds
} from '../../../../../shared/orchestration/hosts/host-resources-contract'

/** The declared pool a selector asks for by `pool=<name>`, if any. */
export function selectorPool(runtime: PoolRuntime, selector: HostSelector): HostPool | null {
  if (selector.kind !== 'match') {
    return null
  }
  const term = selector.conditions.find((condition) => condition.kind === 'pool')
  return term ? getHostPool(runtime.getOrchestrationDb(), term.value) : null
}

function errorText(error: unknown): string {
  return errorMessage(error)
}

/** Members whose pods run now and so count against a budget (suspended ones hold only a volume). */
const RUNNING_STATES = new Set(['creating', 'ready', 'resuming', 'suspending', 'destroying'])

type HeadroomReading = { at: number; settled: boolean; headroom: Promise<PoolHeadroom | null> }

// One capacity step per pool at a time, and a reading reused while young enough: lists and plans
// poll, growth asks for a fresh one.
const readings = new Map<string, HeadroomReading>()

/** How old a quota reading pool-list may reuse. */
export const POOL_HEADROOM_LIST_MAX_AGE_MS = 30_000
/** How old a quota reading a spread plan may reuse (its starts read it fresh when they grow). */
export const POOL_HEADROOM_PLAN_MAX_AGE_MS = 10_000

async function runCapacityStep(pool: HostPool): Promise<PoolHeadroom | null> {
  const port = hostPoolRecipes()
  const printed = port ? await port.capacity(pool) : null
  if (printed === null) {
    return null
  }
  const headroom = parsePoolHeadroom(printed)
  if (!headroom) {
    throw new Error(
      `Pool ${pool.name}: its capacity step printed no {"hard": ..., "used": ...} quota.`
    )
  }
  return headroom
}

/**
 * The room the pool's recipe reports (e.g. its namespace quota); null when it reports none. A
 * reading at most maxAgeMs old is reused, and a step already running is joined, so a burst of
 * lists, plans and starts runs the step once. A failed step is never reused: growth fails closed
 * with its reason, and the next caller runs it again.
 */
export function readPoolHeadroom(pool: HostPool, maxAgeMs = 0): Promise<PoolHeadroom | null> {
  const key = `${pool.name}\n${pool.recipeFingerprint}`
  const now = Date.now()
  const last = readings.get(key)
  if (last && (!last.settled || now - last.at <= maxAgeMs)) {
    return last.headroom
  }
  const headroom = runCapacityStep(pool)
  const reading: HeadroomReading = { at: now, settled: false, headroom }
  readings.set(key, reading)
  headroom.then(
    () => {
      reading.settled = true
    },
    () => {
      if (readings.get(key) === reading) {
        readings.delete(key)
      }
    }
  )
  return headroom
}

/**
 * Makes room in a pool none of whose live members fits: wakes a suspended member of the work's
 * size, else creates one while the pool is under its maximum, its quota (read from its recipe
 * now) and its budget; the tighter limit wins and is named when it blocks. A pool with neither a
 * quota nor a budget does not grow. Returns the member's environment ID, or why not.
 */
export async function growPool(
  runtime: PoolRuntime,
  pool: HostPool,
  weight: WorkWeight,
  needs: WorkNeeds
): Promise<PoolGrowth> {
  const members = activeMembers(runtime, pool)
  const started = Date.now()
  const seconds = () => Math.round((Date.now() - started) / 1000)
  const sizeClass = sizeClassFor(pool.sizes, weight, needs)
  if (!sizeClass) {
    return {
      ok: false,
      reason: `Pool ${pool.name} has no member size for ${weight} work needing ${formatMib(needs.ramMib)} (pool-set --size).`,
      full: false
    }
  }
  const uses = members.map((m) => ({
    sizeClass: m.sizeClass ?? null,
    running: RUNNING_STATES.has(m.state)
  }))
  try {
    const headroom = await readPoolHeadroom(pool)
    const asleep = members.filter((m) => m.state === 'suspended' && m.sizeClass === sizeClass)
    for (const member of asleep) {
      const blocked = poolGrowthRefusal(pool, sizeClass, uses, headroom, true)
      if (blocked) {
        return { ok: false, reason: `Pool ${pool.name}: ${blocked}.`, full: true }
      }
      const environmentId = await resumeMember(runtime, pool, member)
      if (environmentId) {
        armPoolSweep(runtime)
        const note = `Woke pool ${pool.name} ${sizeClass} member ${member.instanceId} (${seconds()} s).`
        return { ok: true, environmentId, note }
      }
    }
    if (members.length < pool.maxMembers) {
      const blocked = poolGrowthRefusal(pool, sizeClass, uses, headroom, false)
      if (blocked) {
        return { ok: false, reason: `Pool ${pool.name}: ${blocked}.`, full: true }
      }
      const environmentId = await createMember(runtime, pool, sizeClass)
      armPoolSweep(runtime)
      return {
        ok: true,
        environmentId,
        note: `Made a new pool ${pool.name} ${sizeClass} member (${seconds()} s).`
      }
    }
  } catch (error) {
    // The recipe's "no capacity" (exit 75) is room that may come back; any other failure is not.
    return {
      ok: false,
      reason: errorText(error),
      full: hostPoolRecipes()?.isCapacityError(error) ?? false
    }
  }
  return {
    ok: false,
    reason: `Pool ${pool.name} is full: ${members.length}/${pool.maxMembers} members, all busy or changing state.`,
    full: true
  }
}

/** A member to place on (with what was done to get it), or why not and whether room may come. */
export type PoolGrowth =
  | { ok: true; environmentId: string; note: string }
  | { ok: false; reason: string; full: boolean }

/**
 * A command or message for a worker on a suspended member wakes the member first; reads never do.
 * A member already waking is waited for by its own resume.
 */
export async function wakePoolMember(runtime: PoolRuntime, environmentId: string): Promise<void> {
  const db = runtime.getOrchestrationDb()
  const member = listPoolMembers(db).find((m) => m.environmentId === environmentId)
  const pool = member ? getHostPool(db, member.pool) : null
  if (!member || !pool) {
    const { wakeOnDemandMember } =
      await import('../../worker-join/pool-manager/on-demand-pool-placement')
    const { coordinatorWorkerTunnels } =
      await import('../../worker-join/coordinator-worker-tunnels-instance')
    await wakeOnDemandMember(
      runtime,
      environmentId,
      (tunnelId) => coordinatorWorkerTunnels()?.isConnected(tunnelId) ?? false
    )
    return
  }
  const waking = resumeInFlight(member.instanceId)
  if (waking) {
    await waking
  } else if (member.state === 'suspended') {
    await resumeMember(runtime, pool, member)
    armPoolSweep(runtime)
  }
}
