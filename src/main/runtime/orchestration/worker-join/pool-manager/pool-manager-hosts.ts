import type { OrchestrationDb } from '../../db/orchestration-db'
import { getStoredHost } from '../../db/hosts/host-registry-store'
import { POOL_MANAGER_LABEL } from './pool-manager-role'
import { listJoinablePools } from '../../db/hosts/joinable-pool-store'
import { listJoinedWorkers } from '../joined-worker-store'
import { poolMode } from '../../../../../shared/orchestration/worker-join/pool-on-demand-settings'

/** Whether a joined host is the manager of an on-demand pool (it takes no work). */
export function isPoolManagerHost(db: OrchestrationDb, environmentId: string): boolean {
  return !!getStoredHost(db, environmentId)?.labels[POOL_MANAGER_LABEL]
}

/** Pods of on-demand pools: each is sized for its one worker, like an elastic pool's member. */
export function onDemandPodHosts(db: OrchestrationDb): Set<string> {
  const pools = new Set(
    listJoinablePools(db)
      .filter((p) => poolMode(p) === 'on-demand')
      .map((p) => p.name)
  )
  if (pools.size === 0) {
    return new Set()
  }
  return new Set(
    listJoinedWorkers(db)
      .filter((w) => w.state === 'joined' && w.pool !== null && pools.has(w.pool))
      .map((w) => w.environmentId)
  )
}
