import {
  normalizeRemotePathMappings,
  type RemotePathMapping
} from '#shared/file-access/remote-path-mapping'

type RemotePathMappingWriteQueue = {
  enqueue: (
    mutate: (current: readonly RemotePathMapping[]) => readonly RemotePathMapping[]
  ) => Promise<RemotePathMapping[]>
  syncExternal: (latest: readonly RemotePathMapping[]) => void
}

/**
 * Serializes remote path mapping writes behind a single promise chain so overlapping toggles,
 * edits, or removals always derive from the latest committed state and never clobber each other.
 */
export function createRemotePathMappingWriteQueue(
  initialMappings: readonly RemotePathMapping[],
  persist: (next: RemotePathMapping[]) => Promise<void>
): RemotePathMappingWriteQueue {
  let authoritative: RemotePathMapping[] = [...initialMappings]
  let pendingCount = 0
  let tail: Promise<void> = Promise.resolve()

  return {
    enqueue: (mutate) => {
      pendingCount += 1
      const run = async (): Promise<RemotePathMapping[]> => {
        const candidate = normalizeRemotePathMappings(mutate(authoritative)) ?? []
        try {
          await persist(candidate)
          authoritative = candidate
          return candidate
        } finally {
          pendingCount -= 1
        }
      }
      const result = pendingCount === 1 ? run() : tail.then(run, run)
      // Keep the queue alive for subsequent mutations even if one write fails.
      tail = result.then(
        () => undefined,
        () => undefined
      )
      return result
    },
    syncExternal: (latest) => {
      if (pendingCount === 0) {
        authoritative = [...latest]
      }
    }
  }
}
