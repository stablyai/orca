import { hashKey, QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { taskStreamKey } from '../screen-state/task-query-storage'
import { readStreamSnapshotSource, recordStreamSnapshotSource } from './task-stream-cache-sync'

describe('streamSnapshotSources cache lifecycle (STA-32919)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('clears recorded snapshot sources on query removal and GC, and ignores uncached hashes', async () => {
    vi.useFakeTimers()
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 5_000 } }
    })
    try {
      const entries = Array.from({ length: 100 }, (_, index) => {
        const queryKey = taskStreamKey('host-1', {
          provider: 'gitlab',
          view: 'project',
          query: `search-${index}`
        })
        const queryHash = hashKey(queryKey)
        const signature = `repo-a|repo-b|search-${index}`
        queryClient.getQueryCache().build(queryClient, { queryKey, gcTime: 5_000 })
        queryClient.setQueryData(queryKey, { items: [] })
        recordStreamSnapshotSource(queryClient, queryHash, signature)
        return { queryKey, queryHash, signature }
      })

      for (const entry of entries) {
        expect(readStreamSnapshotSource(queryClient, entry.queryHash)).toBe(entry.signature)
      }

      // Remove the first 50 explicitly; only those 50 are cleared.
      for (const entry of entries.slice(0, 50)) {
        queryClient.removeQueries({ queryKey: entry.queryKey, exact: true })
      }
      for (const entry of entries.slice(0, 50)) {
        expect(readStreamSnapshotSource(queryClient, entry.queryHash)).toBeUndefined()
      }
      for (const entry of entries.slice(50)) {
        expect(readStreamSnapshotSource(queryClient, entry.queryHash)).toBe(entry.signature)
      }

      // Let TanStack GC expire the remaining 50 after gcTime.
      await vi.advanceTimersByTimeAsync(5_500)
      expect(queryClient.getQueryCache().getAll()).toHaveLength(0)
      for (const entry of entries) {
        expect(readStreamSnapshotSource(queryClient, entry.queryHash)).toBeUndefined()
      }

      // Recording for a queryHash that is not in QueryCache must not retain an orphaned entry.
      const uncachedHash = hashKey(
        taskStreamKey('host-1', { provider: 'gitlab', view: 'project', query: 'not-cached' })
      )
      recordStreamSnapshotSource(queryClient, uncachedHash, 'repo-a')
      expect(readStreamSnapshotSource(queryClient, uncachedHash)).toBeUndefined()
    } finally {
      queryClient.clear()
    }
  })
})
