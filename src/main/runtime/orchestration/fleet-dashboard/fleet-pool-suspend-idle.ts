import type { OrcaRuntimeService } from '../../orca-runtime'
import { listActiveHostWork } from '../db/hosts/host-load'
import { getHostPool, listPoolMembers } from '../db/hosts/host-pool-store'
import { suspendMember } from '../hosts/pools/host-pool-members'
import { OrchestrationError } from '../orchestration-error'
import { noteFleetChanged } from './fleet-event-bus'
import { requireFleetOwner, type FleetActionContext } from './fleet-owner-gate'

/** Suspends now every running member of a pool with no work, as its idle timer would later. */
export async function suspendIdlePoolMembers(
  runtime: OrcaRuntimeService,
  params: { pool: string },
  ctx: FleetActionContext
): Promise<{ pool: string; suspended: string[] }> {
  requireFleetOwner(ctx, 'Suspending pool members')
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const pool = getHostPool(db, params.pool)
  if (!pool) {
    throw new OrchestrationError('not_found', `No pool is named ${params.pool}.`, {
      effectsApplied: false
    })
  }
  const idle = listPoolMembers(db, pool.name).filter(
    (member) =>
      member.state === 'ready' &&
      member.environmentId !== null &&
      listActiveHostWork(db, member.environmentId).length === 0
  )
  await Promise.all(idle.map((member) => suspendMember(runtime, pool, member)))
  noteFleetChanged()
  const suspended = listPoolMembers(db, pool.name)
    .filter((m) => m.state === 'suspended' && idle.some((i) => i.instanceId === m.instanceId))
    .map((m) => m.instanceId)
  return { pool: pool.name, suspended }
}
