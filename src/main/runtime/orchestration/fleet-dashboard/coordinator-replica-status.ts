import type { CoordinatorReplicaStatus } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'

type ReplicaStatusProvider = () => CoordinatorReplicaStatus

let provider: ReplicaStatusProvider | null = null

/** HA mode registers its leader view here (a cached memory read); without one this Orca is a
 *  single coordinator. Returns the unregister. */
export function setCoordinatorReplicaStatusProvider(next: ReplicaStatusProvider): () => void {
  provider = next
  return () => {
    if (provider === next) {
      provider = null
    }
  }
}

export function coordinatorReplicaStatus(): CoordinatorReplicaStatus {
  if (!provider) {
    return { mode: 'basic' }
  }
  try {
    return provider()
  } catch (error) {
    console.warn('[fleet] coordinator replica status provider failed', error)
    return { mode: 'unavailable' }
  }
}
