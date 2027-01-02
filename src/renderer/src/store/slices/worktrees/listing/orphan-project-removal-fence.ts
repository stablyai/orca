import type { ExecutionHostId } from '#shared/execution-host/execution-host'

type Fence = { generation: number; active: number }
type ListingToken = { key: string; generation: number }

const fences = new Map<string, Fence>()

function keyFor(repoId: string, hostId: ExecutionHostId): string {
  return `${repoId}\0${hostId}`
}

export function captureOrphanRemovalListingToken(
  repoId: string,
  hostId: ExecutionHostId
): ListingToken {
  const key = keyFor(repoId, hostId)
  return { key, generation: fences.get(key)?.generation ?? 0 }
}

export function isCurrentOrphanRemovalListing(token: ListingToken): boolean {
  const fence = fences.get(token.key)
  return (fence?.active ?? 0) === 0 && (fence?.generation ?? 0) === token.generation
}

export function beginOrphanProjectRemoval(repoId: string, hostId: ExecutionHostId): () => void {
  const key = keyFor(repoId, hostId)
  const fence = fences.get(key) ?? { generation: 0, active: 0 }
  fence.generation += 1
  fence.active += 1
  fences.set(key, fence)
  let finished = false
  return () => {
    if (finished) {
      return
    }
    finished = true
    fence.active -= 1
    if (fence.active === 0) {
      fence.generation += 1
    }
  }
}
