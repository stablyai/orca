import type { JoinablePool } from '../../../../../shared/orchestration/worker-join/worker-join-contract'
import { podSlots } from '../../../../../shared/orchestration/worker-join/pool-on-demand-settings'
import { poolManagerStatus } from './on-demand-pool-controller'

/** The pool's agents per pod: its own setting, else the running chart's, else null (Auto by size). */
export function poolAgentsPerPod(pool: JoinablePool): number | null {
  return pool.memberMaxWorkers ?? poolManagerStatus(pool.name)?.chart?.agentsPerPod ?? null
}

/** The limit on agents the pool's pod `name` runs at once, by the size the manager made it with;
 *  null with Auto, where its size decides by resource fit. */
export function poolPodSlots(pool: JoinablePool, name: string): number | null {
  const agentsPerPod = poolAgentsPerPod(pool)
  if (agentsPerPod === null) {
    return null
  }
  const size = poolManagerStatus(pool.name)?.pods.find((p) => p.name === name)?.size ?? pool.size
  return podSlots(size, agentsPerPod)
}
