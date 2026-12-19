import type { OrchestrationDb } from '../../db/orchestration-db'
import { ownerRemovedHostNames } from '../../db/fleet/fleet-event-store'
import {
  joinedThisPod,
  type PoolPlan,
  type PoolPodMember
} from '../../../../../shared/orchestration/worker-join/pool-pod-plan'
import type { PoolManagerSyncResult } from '../../../../../shared/orchestration/worker-join/pool-manager-contract'
import { ownerRemovedVolumes, reusableVolumes, volumesToDelete } from './pool-plan-effects'

// By pool: kept volumes whose pod never joined, not handed on until a member joins on one.
const unjoinableByPool = new Map<string, Set<string>>()

function unjoinableOf(pool: string): Set<string> {
  let set = unjoinableByPool.get(pool)
  if (!set) {
    set = new Set()
    unjoinableByPool.set(pool, set)
  }
  return set
}

export function forgetUnjoinableVolumes(pool: string): void {
  unjoinableByPool.delete(pool)
}

/**
 * onRetire: reuse. free: kept claims a new pod binds before a volume is made (a pod on a pruned
 * member's joins anew); removed: free claims of hosts the owner removed, deleted, never handed on.
 * Without reuse, none of either.
 */
export function poolReuseVolumes(
  db: OrchestrationDb,
  pool: string,
  reuse: boolean,
  observed: PoolManagerSyncResult,
  members: ReadonlyMap<string, PoolPodMember>
): { free: string[]; removed: Set<string> } {
  if (!reuse) {
    return { free: [], removed: new Set() }
  }
  const unjoinable = unjoinableOf(pool)
  for (const [name, member] of members) {
    if (member.connected) {
      unjoinable.delete(name)
    }
  }
  const removed = ownerRemovedVolumes(observed, ownerRemovedHostNames(db, pool))
  return {
    free: reusableVolumes(observed, members, new Set([...removed, ...unjoinable])),
    removed
  }
}

/** Volumes to delete after the plan; first notes those of pods it reaps that never joined. */
export function planVolumesToDelete(
  pool: string,
  removed: ReadonlySet<string>,
  input: Omit<Parameters<typeof volumesToDelete>[0], 'removed' | 'unjoinable'>
): string[] {
  noteUnjoinableVolumes(pool, input.result, input.plan, input.members)
  return volumesToDelete({ ...input, removed, unjoinable: unjoinableOf(pool) })
}

function noteUnjoinableVolumes(
  pool: string,
  observed: PoolManagerSyncResult,
  plan: PoolPlan,
  members: ReadonlyMap<string, PoolPodMember>
): void {
  const reaped = new Set(plan.delete.map((d) => d.name))
  const unjoinable = unjoinableOf(pool)
  for (const pod of observed.pods) {
    const neverJoined = reaped.has(pod.name) && !joinedThisPod(pod, members.get(pod.name))
    if (pod.volume && neverJoined && (pod.phase === 'failed' || pod.problem?.kind !== 'no-room')) {
      unjoinable.add(pod.volume)
    }
  }
}
