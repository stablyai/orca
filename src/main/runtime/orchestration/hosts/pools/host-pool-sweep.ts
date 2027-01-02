import type { PoolRuntime } from './host-pool-recipe-port'
import {
  getHostPool,
  listPoolMembers,
  moveMember,
  setMemberIdleSince,
  type StoredPoolMember
} from '../../db/hosts/host-pool-store'
import { countHostLoads } from '../../db/hosts/host-load'
import { suspendMember } from './host-pool-members'
import { heldPlaces, serializedPlacement } from '../host-placement-holds'

const MIN_PASS_MS = 15_000
const MAX_PASS_MS = 5 * 60_000

const timers = new WeakMap<object, ReturnType<typeof setTimeout>>()

/** How soon the next idle pass is due: half the shortest idle window, or null when none applies. */
function nextPassMs(runtime: PoolRuntime): number | null {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const windows = listPoolMembers(db)
    .filter((member) => member.state === 'ready')
    .map((member) => getHostPool(db, member.pool)?.idleSuspendSeconds ?? 0)
    .filter((seconds) => seconds > 0)
  if (windows.length === 0) {
    return null
  }
  return Math.min(MAX_PASS_MS, Math.max(MIN_PASS_MS, (Math.min(...windows) * 1000) / 2))
}

/**
 * The idle decision for one member, taken in the placement's serialized step so a start choosing
 * this member and its suspend never cross: true when it was claimed for suspending.
 */
function claimIdleMember(runtime: PoolRuntime, member: StoredPoolMember): boolean {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const pool = getHostPool(db, member.pool)
  const environmentId = member.environmentId
  if (!pool || pool.idleSuspendSeconds === 0 || !environmentId) {
    return false
  }
  const load = countHostLoads(db, [environmentId]).get(environmentId) ?? 0
  const now = Date.now()
  if (load + heldPlaces(environmentId) > 0) {
    setMemberIdleSince(db, member.instanceId, null)
    return false
  }
  if (member.idleSince === null) {
    setMemberIdleSince(db, member.instanceId, new Date(now).toISOString())
    return false
  }
  if (now - Date.parse(member.idleSince) < pool.idleSuspendSeconds * 1000) {
    return false
  }
  return moveMember(db, member.instanceId, ['ready'], 'suspending')
}

/** Suspends ready members that have had no work for their pool's idle window. */
async function idlePass(runtime: PoolRuntime): Promise<void> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  for (const member of listPoolMembers(db).filter((m) => m.state === 'ready')) {
    const claimed = await serializedPlacement(async () => claimIdleMember(runtime, member))
    const pool = getHostPool(db, member.pool)
    if (claimed && pool) {
      await suspendMember(runtime, pool, member, true)
    }
  }
}

/**
 * Keeps one idle-pass timer while any member could be suspended; it stops by itself when none is
 * ready, and placement re-arms it when a member wakes or is made. No fixed interval runs.
 */
export function armPoolSweep(runtime: PoolRuntime): void {
  if (timers.has(runtime)) {
    return
  }
  const delay = nextPassMs(runtime)
  if (delay === null) {
    return
  }
  const timer = setTimeout(() => {
    void idlePass(runtime)
      .catch((error) => console.warn('[orchestration] Pool idle pass failed:', error))
      .finally(() => {
        timers.delete(runtime)
        armPoolSweep(runtime)
      })
  }, delay)
  timer.unref?.()
  timers.set(runtime, timer)
}
