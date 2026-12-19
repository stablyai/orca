import type { PoolMemberState } from '../../../../../shared/orchestration/hosts/host-pool-contract'
import type { WorkWeight } from '../../../../../shared/orchestration/hosts/host-registry-contract'

/** A pool member changed state (or was made or removed): the fleet log listens. */
export type PoolMemberChange = {
  pool: string
  instanceId: string
  from: readonly PoolMemberState[] | null
  to: PoolMemberState | 'removed'
  environmentId: string | null
  sizeClass?: WorkWeight | null
}

type Observer = (change: PoolMemberChange) => void

const observers = new Set<Observer>()

export function onPoolMemberChange(observer: Observer): () => void {
  observers.add(observer)
  return () => observers.delete(observer)
}

export function notePoolMemberChange(change: PoolMemberChange): void {
  for (const observer of observers) {
    try {
      observer(change)
    } catch (error) {
      console.warn('[orchestration] a pool member observer failed', change.instanceId, error)
    }
  }
}
