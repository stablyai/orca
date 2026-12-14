import type { OrchestrationDb } from '../../db/orchestration-db'
import { notePoolPodSizes } from '../../db/hosts/joinable-pool-store'
import { activePoolMembers } from '../joined-worker-store'
import type {
  JoinablePool,
  JoinablePoolSize
} from '../../../../../shared/orchestration/worker-join/worker-join-contract'
import type { ObservedPoolPod } from '../../../../../shared/orchestration/worker-join/pool-pod-plan'

/** Records reported pod sizes, keeping gone pods whose host may come back; true on a change. */
export function notePodSizes(
  db: OrchestrationDb,
  pool: JoinablePool,
  pods: readonly ObservedPoolPod[]
): boolean {
  const members = new Set(activePoolMembers(db, pool.name).map((w) => w.name))
  const sizes = new Map<string, JoinablePoolSize>(
    Object.entries(pool.podSizes ?? {}).filter(([name]) => members.has(name))
  )
  for (const pod of pods) {
    // A pod without a readable size reports 0 CPU; it is skipped, not recorded.
    if (pod.phase !== 'failed' && pod.size.cpu > 0 && pod.size.memoryMib >= 512) {
      sizes.set(pod.name, pod.size)
    }
  }
  return notePoolPodSizes(
    db,
    pool.name,
    Object.fromEntries([...sizes].sort(([a], [b]) => a.localeCompare(b)))
  )
}
