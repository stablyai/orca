import type { QueryClient } from '@tanstack/react-query'

// Records the resolved hosted repo signature behind each live stream snapshot so a reconnect
// or remount within STREAM_FRESH_MS detects stale widened snapshots before skipping reads.
const streamSnapshotSources = new WeakMap<QueryClient, Map<string, string>>()

function streamSnapshotSourcesOf(queryClient: QueryClient): Map<string, string> {
  let map = streamSnapshotSources.get(queryClient)
  if (!map) {
    const entries = new Map<string, string>()
    streamSnapshotSources.set(queryClient, entries)
    queryClient.getQueryCache().subscribe((event) => {
      if (event.type === 'removed') {
        entries.delete(event.query.queryHash)
      }
    })
    map = entries
  }
  return map
}

export function recordStreamSnapshotSource(
  queryClient: QueryClient,
  queryHash: string,
  sourceSignature: string
): void {
  if (!queryClient.getQueryCache().get(queryHash)) {
    streamSnapshotSources.get(queryClient)?.delete(queryHash)
    return
  }
  streamSnapshotSourcesOf(queryClient).set(queryHash, sourceSignature)
}

export function readStreamSnapshotSource(
  queryClient: QueryClient,
  queryHash: string
): string | undefined {
  return streamSnapshotSources.get(queryClient)?.get(queryHash)
}

export function clearStreamSnapshotSource(queryClient: QueryClient, queryHash: string): void {
  streamSnapshotSources.get(queryClient)?.delete(queryHash)
}
