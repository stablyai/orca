import type { OrcaRuntimeService } from '../../../orca-runtime'
import type {
  PoolDemand,
  PoolPlan,
  PoolPodMember
} from '../../../../../shared/orchestration/worker-join/pool-pod-plan'
import type {
  PoolManagerPod,
  PoolManagerSyncResult
} from '../../../../../shared/orchestration/worker-join/pool-manager-contract'
import { podSlots } from '../../../../../shared/orchestration/worker-join/pool-on-demand-settings'
import { closePodHosts } from './pool-pod-closing'

export type ControllerRuntime = Pick<
  OrcaRuntimeService,
  'getOrchestrationDb' | 'callOrchestrationWorkerServer' | 'resolveOrchestrationWorkerServer'
> & { getFederationLeases?: () => unknown }

export function podStates(
  result: PoolManagerSyncResult,
  members: Map<string, PoolPodMember>,
  agentsPerPod: number | null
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
    return {
      name: pod.name,
      state,
      size: pod.size,
      problem: pod.problem?.message ?? null,
      agents: member?.agents ?? 0,
      slots: podSlots(pod.size, agentsPerPod)
    }
  })
}

/** Kept volumes no pod mounts. */
export function freeVolumes(result: PoolManagerSyncResult): string[] {
  const used = new Set(result.pods.flatMap((p) => (p.volume ? [p.volume] : [])))
  return (result.volumes ?? []).filter((v) => !used.has(v))
}

/**
 * Volumes to delete now: those no member will come back to (its host was removed); with
 * onRetire: delete, every volume whose pod goes or is gone; with reuse, free volumes beyond the
 * pool's max pods (none of which a waiting start or this plan's new pods take).
 */
export function volumesToDelete(input: {
  result: PoolManagerSyncResult
  members: Map<string, PoolPodMember>
  plan: PoolPlan
  demands: readonly PoolDemand[]
  maxPods: number
}): string[] {
  const { result, members, plan, demands, maxPods } = input
  const free = freeVolumes(result)
  const wanted = new Set([
    ...demands.flatMap((d) => (d.volume ? [d.volume] : [])),
    ...plan.create.flatMap((c) => (c.volume && c.volume !== 'new' ? [c.volume] : []))
  ])
  const orphans = free.filter((v) => !members.has(v) && !wanted.has(v))
  if (result.chart.volumeRetire === 'delete') {
    const going = new Set(plan.delete.map((d) => d.name))
    const leaving = result.pods.flatMap((p) => (p.volume && going.has(p.name) ? [p.volume] : []))
    return [...new Set([...free.filter((v) => !wanted.has(v)), ...leaving])]
  }
  const spare = free.filter((v) => !wanted.has(v) && !orphans.includes(v))
  const kept = (result.volumes ?? []).length - orphans.length
  return [...orphans, ...spare.slice(0, Math.max(0, kept - maxPods))]
}

/** A deleted pod on temporary disk never comes back: its host is retired once the pod is gone. */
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
  const { retireGoneMember } = await import('../../hosts/orphaned-joined-hosts')
  for (const environmentId of gone) {
    await retireGoneMember(runtime, environmentId, 'pod-deleted').catch(() => undefined)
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
