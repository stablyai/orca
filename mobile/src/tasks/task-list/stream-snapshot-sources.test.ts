import { hashKey, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, useRef } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { taskStreamKey } from '../screen-state/task-query-storage'
import {
  readStreamSnapshotSource,
  recordStreamSnapshotSource,
  useTaskStreamCacheSync
} from './task-stream-cache-sync'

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

  it('clears per-query invalidation epochs on QueryCache removal and GC (STA-32970)', async () => {
    vi.useFakeTimers()
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 5_000 } }
    })
    const inFlight = new WeakMap<RpcClient, Map<string, Promise<string>>>()
    let syncApi!: ReturnType<typeof useTaskStreamCacheSync>
    function Harness() {
      const clientRef = useRef<RpcClient | null>(null)
      syncApi = useTaskStreamCacheSync(queryClient, 'host-1', clientRef, inFlight, () => {})
      return null
    }
    let root: ReactTestRenderer | null = null
    try {
      act(() => {
        root = create(
          createElement(QueryClientProvider, { client: queryClient }, createElement(Harness))
        )
      })
      const entries = Array.from({ length: 50 }, (_, index) => {
        const queryKey = taskStreamKey('host-1', {
          provider: 'gitlab',
          view: 'project',
          query: `ephemeral-search-${index}`
        })
        const queryHash = hashKey(queryKey)
        queryClient.getQueryCache().build(queryClient, { queryKey, gcTime: 5_000 })
        queryClient.setQueryData(queryKey, { items: [] })
        return { queryKey, queryHash }
      })
      act(() => {
        syncApi.invalidateTaskStreams({
          queryHashes: new Set(entries.map((entry) => entry.queryHash)),
          resetData: false
        })
      })
      for (const entry of entries) {
        expect(syncApi.getStreamInvalidationEpoch('gitlab', 'project', entry.queryHash)).toBe(1)
      }

      // Explicitly removing the first 25 clears their per-query epochs while keeping the remaining 25.
      for (const entry of entries.slice(0, 25)) {
        queryClient.removeQueries({ queryKey: entry.queryKey, exact: true })
      }
      for (const entry of entries.slice(0, 25)) {
        expect(syncApi.getStreamInvalidationEpoch('gitlab', 'project', entry.queryHash)).toBe(0)
      }
      for (const entry of entries.slice(25)) {
        expect(syncApi.getStreamInvalidationEpoch('gitlab', 'project', entry.queryHash)).toBe(1)
      }

      // TanStack GC expiring the remaining 25 clears all remaining per-query epochs.
      await vi.advanceTimersByTimeAsync(5_500)
      expect(queryClient.getQueryCache().getAll()).toHaveLength(0)
      for (const entry of entries) {
        expect(syncApi.getStreamInvalidationEpoch('gitlab', 'project', entry.queryHash)).toBe(0)
      }

      // An in-flight read started before invalidation still sees the bumped epoch even if QueryCache removes the query mid-flight, then clears on settle.
      const inFlightKey = taskStreamKey('host-1', {
        provider: 'gitlab',
        view: 'project',
        query: 'in-flight-search'
      })
      const inFlightHash = hashKey(inFlightKey)
      queryClient.getQueryCache().build(queryClient, { queryKey: inFlightKey, gcTime: 5_000 })
      queryClient.setQueryData(inFlightKey, { items: [] })
      const startedEpoch = syncApi.getStreamInvalidationEpoch('gitlab', 'project', inFlightHash)
      const releaseRead = syncApi.retainStreamEpochRead(inFlightHash)
      act(() => {
        syncApi.invalidateTaskStreams({ queryHashes: new Set([inFlightHash]), resetData: false })
      })
      queryClient.removeQueries({ queryKey: inFlightKey, exact: true })
      expect(syncApi.getStreamInvalidationEpoch('gitlab', 'project', inFlightHash)).toBe(
        startedEpoch + 1
      )
      releaseRead()
      expect(syncApi.getStreamInvalidationEpoch('gitlab', 'project', inFlightHash)).toBe(0)

      // Bumping an uncached hash with no active read must not retain an orphaned entry.
      const orphanHash = hashKey(
        taskStreamKey('host-1', { provider: 'gitlab', view: 'project', query: 'orphan-search' })
      )
      act(() => {
        syncApi.invalidateTaskStreams({ queryHashes: new Set([orphanHash]), resetData: false })
      })
      expect(syncApi.getStreamInvalidationEpoch('gitlab', 'project', orphanHash)).toBe(0)
    } finally {
      act(() => root?.unmount())
      queryClient.clear()
    }
  })
})
