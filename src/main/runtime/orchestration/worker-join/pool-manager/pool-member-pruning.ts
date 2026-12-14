import {
  POD_LOST_GRACE_MS,
  type PoolPlan,
  type PoolPodMember
} from '../../../../../shared/orchestration/worker-join/pool-pod-plan'
import type { PoolManagerSyncResult } from '../../../../../shared/orchestration/worker-join/pool-manager-contract'
import { podlessMembers, retireDeletedPods, type ControllerRuntime } from './pool-plan-effects'
import { noteParkedPods } from './parked-pool-pods'
import { leaseJoinedPoolPods } from '../../hosts/host-liveness-hooks'

/**
 * Members whose pod is gone and whose volume is gone too (deleted, or never had one) cannot come
 * back: each is retired once it stayed so for the grace period. Returns those retired now.
 */
async function prunePodlessMembers(
  runtime: ControllerRuntime,
  input: {
    result: PoolManagerSyncResult
    members: Map<string, PoolPodMember>
    envByName: Map<string, string>
    podlessSince: Map<string, number>
    nowMs: number
  }
): Promise<Set<string>> {
  const { result, members, envByName, podlessSince, nowMs } = input
  const pods = new Set(result.pods.map((p) => p.name))
  const volumes = new Set([...(result.volumes ?? []), ...(result.leavingVolumes ?? [])])
  const due: string[] = []
  for (const [name, environmentId] of envByName) {
    if (pods.has(name) || volumes.has(name) || members.get(name)?.connected) {
      podlessSince.delete(environmentId)
      continue
    }
    const since = podlessSince.get(environmentId) ?? nowMs
    podlessSince.set(environmentId, since)
    if (nowMs - since > POD_LOST_GRACE_MS) {
      due.push(environmentId)
    }
  }
  const known = new Set(envByName.values())
  for (const environmentId of podlessSince.keys()) {
    if (!known.has(environmentId)) {
      podlessSince.delete(environmentId)
    }
  }
  if (due.length === 0) {
    return new Set()
  }
  const { retireGoneMember } = await import('../../hosts/orphaned-joined-hosts')
  const retired = new Set<string>()
  for (const environmentId of due) {
    try {
      await retireGoneMember(runtime, environmentId, 'pod-deleted')
      podlessSince.delete(environmentId)
      retired.add(environmentId)
    } catch (error) {
      console.warn(
        '[pool-manager] could not retire a member whose pod and volume are gone:',
        error instanceof Error ? error.message : error
      )
    }
  }
  return retired
}

/**
 * After a sync: members of deleted pods that cannot come back are retired (at once without kept
 * volumes, after the grace period once pod and volume are gone); the rest wait parked. Ready
 * pods are leased.
 */
export async function settleMembers(
  runtime: ControllerRuntime,
  pool: string,
  input: {
    reuse: boolean
    plan: PoolPlan
    result: PoolManagerSyncResult
    members: Map<string, PoolPodMember>
    envByName: Map<string, string>
    podlessSince: Map<string, number>
    nowMs: number
  }
): Promise<void> {
  const { reuse, plan, result, envByName } = input
  if (!reuse) {
    await retireDeletedPods(runtime, plan, result, envByName)
  }
  const pruned = await prunePodlessMembers(runtime, input)
  noteParkedPods(
    pool,
    reuse ? podlessMembers(result, envByName).filter((id) => !pruned.has(id)) : []
  )
  // A ready pod is leased now, also one back on its kept volume (no longer parked).
  leaseJoinedPoolPods(runtime)
}
