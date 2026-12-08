import { getHostPool, listPoolMembers } from '../../db/hosts/host-pool-store'
import { hostPoolRecipes, type PoolRuntime } from './host-pool-recipe-port'
import { destroyMember, finishCreate, resumeMember, suspendMember } from './host-pool-members'
import { armPoolSweep } from './host-pool-sweep'

/**
 * Finishes the steps a restart cut short, each by running it again (create is keyed by the instance
 * ID, so the recipe returns the same server), then starts the idle timer if any member needs it.
 */
export async function reconcilePools(runtime: PoolRuntime): Promise<void> {
  if (!hostPoolRecipes()) {
    return
  }
  const db = runtime.getOrchestrationDb()
  await Promise.all(
    listPoolMembers(db).map(async (member) => {
      const pool = getHostPool(db, member.pool)
      if (!pool) {
        return
      }
      try {
        if (member.state === 'creating') {
          await finishCreate(runtime, pool, member)
        } else if (member.state === 'resuming') {
          await resumeMember(runtime, pool, member, true)
        } else if (member.state === 'suspending') {
          await suspendMember(runtime, pool, member, true)
        } else if (member.state === 'destroying') {
          await destroyMember(runtime, pool, member)
        }
      } catch (error) {
        console.warn(`[orchestration] Pool member ${member.instanceId} reconcile failed:`, error)
      }
    })
  )
  armPoolSweep(runtime)
}
