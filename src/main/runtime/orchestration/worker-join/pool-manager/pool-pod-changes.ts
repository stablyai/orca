import type {
  ObservedPoolPod,
  PoolPlan
} from '../../../../../shared/orchestration/worker-join/pool-pod-plan'

/** A pod an on-demand pool made or deleted, for the fleet log. */
export type PoolPodChange = {
  pool: string
  pod: string
  change: 'created' | 'deleted'
  environmentId: string | null
  reason: string | null
}

type Listener = (change: PoolPodChange) => void

const listeners = new Set<Listener>()

export function onPoolPodChange(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Pods the sync made (new names in its answer) and deleted (asked and now gone). */
export function poolPodChanges(
  pool: string,
  before: readonly ObservedPoolPod[],
  after: readonly ObservedPoolPod[],
  plan: Pick<PoolPlan, 'delete'>,
  envByName: ReadonlyMap<string, string>
): PoolPodChange[] {
  const had = new Set(before.map((pod) => pod.name))
  const left = new Set(after.map((pod) => pod.name))
  const created = after
    .filter((pod) => !had.has(pod.name))
    .map((pod) => ({
      pool,
      pod: pod.name,
      change: 'created' as const,
      environmentId: null,
      reason: `${pod.size.cpu} CPU, ${pod.size.memoryMib} MiB${pod.volume ? `, on claim ${pod.volume}` : ''}`
    }))
  const deleted = plan.delete
    .filter(({ name }) => !left.has(name))
    .map(({ name, reason }) => ({
      pool,
      pod: name,
      change: 'deleted' as const,
      environmentId: envByName.get(name) ?? null,
      reason
    }))
  return [...created, ...deleted]
}

export function notePoolPodChanges(changes: readonly PoolPodChange[]): void {
  for (const change of changes) {
    for (const listener of listeners) {
      try {
        listener(change)
      } catch (error) {
        console.warn('[pool-manager] a pod change listener failed', error)
      }
    }
  }
}
