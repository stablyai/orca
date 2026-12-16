// Paired routes and direct SSH share storage; eviction and sweeps must check every owner's retention.
const probes = new Set<(partition: string) => boolean>()

const copies = new Map<string, Set<Promise<void>>>()

export function retainCookieCopyPartition(partition: string): () => void {
  const owners = copies.get(partition) ?? new Set<Promise<void>>()
  const { promise, resolve } = Promise.withResolvers<void>()
  owners.add(promise)
  copies.set(partition, owners)
  return () => {
    owners.delete(promise)
    if (!owners.size) {
      copies.delete(partition)
    }
    resolve()
  }
}

export function pendingCookieCopies(partition: string): Promise<void[]> | undefined {
  const owners = copies.get(partition)
  return owners && Promise.all(owners)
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
