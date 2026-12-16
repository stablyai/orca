// Paired routes and direct SSH share storage; eviction and sweeps must check every owner's retention.
const probes = new Set<(partition: string) => boolean>()

const copies = new Map<string, Set<symbol>>()
const onIdle = new Map<string, () => void>()

export function retainCookieCopyPartition(partition: string): () => void {
  const owners = copies.get(partition) ?? new Set<symbol>()
  const owner = Symbol()
  owners.add(owner)
  copies.set(partition, owners)
  return () => {
    if (owners.delete(owner) && !owners.size) {
      copies.delete(partition)
      notifyRoutePartitionReleased(partition)
    }
  }
}

export function whenRoutePartitionIdle(partition: string, cleanup: () => void): void {
  onIdle.set(partition, cleanup)
  notifyRoutePartitionReleased(partition)
}

export function notifyRoutePartitionReleased(partition: string): void {
  const cleanup = onIdle.get(partition)
  if (cleanup && !isBrowserRoutePartitionRetainedByAnyOwner(partition)) {
    onIdle.delete(partition)
    cleanup()
  }
}

export function registerBrowserRoutePartitionRetentionProbe(
  probe: (partition: string) => boolean
): () => void {
  probes.add(probe)
  return () => {
    probes.delete(probe)
  }
}

export function isBrowserRoutePartitionRetainedByAnyOwner(partition: string): boolean {
  if (copies.has(partition)) {
    return true
  }
  for (const probe of probes) {
    if (probe(partition)) {
      return true
    }
  }
  return false
}
