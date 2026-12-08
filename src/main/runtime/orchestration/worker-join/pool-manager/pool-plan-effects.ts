import type { OrcaRuntimeService } from '../../../orca-runtime'
import type {
  PoolPlan,
  PoolPodMember
} from '../../../../../shared/orchestration/worker-join/pool-pod-plan'
import type {
  PoolManagerPod,
  PoolManagerSyncResult
} from '../../../../../shared/orchestration/worker-join/pool-manager-contract'
import { closePodHosts } from './pool-pod-closing'

export type ControllerRuntime = Pick<
  OrcaRuntimeService,
  'getOrchestrationDb' | 'callOrchestrationWorkerServer' | 'resolveOrchestrationWorkerServer'
>

export function podStates(
  result: PoolManagerSyncResult,
  members: Map<string, PoolPodMember>
): PoolManagerPod[] {
  return result.pods.map((pod) => {
    const member = members.get(pod.name)
    const state: PoolManagerPod['state'] =
      pod.phase === 'failed'
        ? 'failed'
        : member?.busy
          ? 'busy'
          : member?.connected
            ? 'idle'
            : pod.problem?.kind === 'no-room'
              ? 'waiting-room'
              : 'starting'
    return { name: pod.name, state, size: pod.size, problem: pod.problem?.message ?? null }
  })
}

/** Volumes of the pool no pod uses and no member will come back to (its host was removed). */
export function orphanVolumes(
  result: PoolManagerSyncResult,
  members: Map<string, PoolPodMember>
): string[] {
  const used = new Set(result.pods.flatMap((p) => (p.volume ? [p.volume] : [])))
  return (result.volumes ?? []).filter((v) => !used.has(v) && !members.has(v))
}

/** A deleted pod on temporary disk never comes back: its member is retired (once the pod is gone). */
export async function retireDeletedPods(
  runtime: ControllerRuntime,
  plan: PoolPlan,
  result: PoolManagerSyncResult,
  envByName: Map<string, string>
): Promise<void> {
  const left = new Set(result.pods.map((pod) => pod.name))
  const gone = plan.delete.flatMap(({ name }) =>
    left.has(name) ? [] : (envByName.get(name) ?? [])
  )
  if (gone.length === 0) {
    return
  }
  const { retireJoinedHost } = await import('../joined-worker-removal')
  for (const environmentId of gone) {
    await retireJoinedHost(runtime, environmentId).catch(() => undefined)
  }
}

/** Members whose pod is gone: on a kept volume they are parked, not live, until a pod returns. */
export function podlessMembers(
  result: PoolManagerSyncResult,
  envByName: Map<string, string>
): string[] {
  const left = new Set(result.pods.map((pod) => pod.name))
  return [...envByName].flatMap(([name, environmentId]) => (left.has(name) ? [] : [environmentId]))
}

/** The plan without the deletes and frees of pods a start took since it was made. */
export async function closeHosts(
  runtime: ControllerRuntime,
  plan: PoolPlan,
  members: Map<string, PoolPodMember>,
  envByName: Map<string, string>
): Promise<PoolPlan> {
  const names = [...plan.delete.map((d) => d.name), ...plan.free]
  const closed = await closePodHosts(
    runtime.getOrchestrationDb(),
    names.flatMap((name) => {
      const environmentId = envByName.get(name)
      return environmentId ? [{ environmentId, wasBusy: members.get(name)?.busy === true }] : []
    })
  )
  const stays = (name: string) => {
    const environmentId = envByName.get(name)
    return environmentId === undefined || closed.has(environmentId)
  }
  return {
    ...plan,
    delete: plan.delete.filter((d) => stays(d.name)),
    free: plan.free.filter(stays)
  }
}
