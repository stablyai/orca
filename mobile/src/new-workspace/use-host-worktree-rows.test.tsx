import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hostWorktreeCatalogKey } from '../host-screen/catalog/host-list-queries'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { WorktreeCatalogSnapshot } from '../worktree/catalog/worktree-catalog-snapshot-client'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { NEW_WORKSPACE_ROWS_STALE_MS, useHostWorktreeRows } from './use-host-worktree-rows'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))

function makeRow(branch: string): Worktree {
  return {
    worktreeId: `repo-1::/w/${branch}`,
    repoId: 'repo-1',
    repo: 'demo',
    branch,
    displayName: branch,
    path: `/w/${branch}`,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null
  }
}

function makeFakeClient() {
  const methods: string[] = []
  let state: ConnectionState = 'connected'
  let onEvent: ((payload: unknown) => void) | null = null
  const stateListeners = new Set<(next: ConnectionState) => void>()
  let lastConnectedAt = Date.now()
  const client: RpcClient = {
    sendRequest: async (method) => {
      methods.push(method)
      return {
        id: '1',
        ok: true,
        result: {
          snapshotId: `snap-${methods.length}`,
          worktrees: [makeRow('main'), makeRow('added')]
        }
      }
    },
    subscribe: (_method, _params, handler) => {
      onEvent = handler
      return () => {
        onEvent = null
      }
    },
    updateTerminalSubscriptionViewport: () => {},
    getState: () => state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => lastConnectedAt,
    getLastInboundAt: () => Date.now(),
    onStateChange: (listener) => {
      stateListeners.add(listener)
      return () => stateListeners.delete(listener)
    },
    notifyForeground: () => {},
    close: () => {}
  }
  return {
    client,
    methods,
    emit: (payload: unknown) => onEvent?.(payload),
    setState: (next: ConnectionState) => {
      state = next
      if (next === 'connected') {
        lastConnectedAt = Date.now()
      }
      stateListeners.forEach((listener) => listener(next))
    }
  }
}

const flush = async () => {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('useHostWorktreeRows', () => {
  let renderer: ReactTestRenderer | undefined
  let queryClient: QueryClient

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-09T12:00:00Z'))
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  })

  afterEach(() => {
    act(() => renderer?.unmount())
    queryClient.clear()
    vi.useRealTimers()
  })

  it('reuses recent cached rows, ignores agent ticks, and refreshes on structural events and reconnect', async () => {
    const key = hostWorktreeCatalogKey('host-1')
    const cached: WorktreeCatalogSnapshot = { snapshotId: null, worktrees: [makeRow('main')] }
    queryClient.setQueryData(key, cached, { updatedAt: Date.now() - 10_000 })

    const fake = makeFakeClient()
    let seenBranches: string[] = []
    function Harness({ connected }: { connected: boolean }) {
      const rows = useHostWorktreeRows(fake.client, connected, 'host-1')
      seenBranches = rows.map((row) => row.branch)
      return null
    }

    await act(async () => {
      renderer = create(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(Harness, { connected: true })
        )
      )
    })
    await flush()

    // Cached rows are 10s old (< 60s): no worktree.ps on mount, initial ready, or agent row ticks.
    expect(seenBranches).toEqual(['main'])
    expect(fake.methods).toEqual([])

    await act(async () => {
      fake.emit({ type: 'ready', subscriptionId: 'sub-1' })
      fake.emit({ type: 'worktreeRowsChanged' })
      fake.emit({ type: 'agentListChanged' })
    })
    await flush()
    expect(fake.methods).toEqual([])

    // Structural change triggers one refresh.
    await act(async () => {
      fake.emit({ type: 'worktreesChanged', repoId: 'repo-1' })
    })
    await flush()
    expect(fake.methods).toEqual(['worktree.ps'])
    expect(seenBranches).toEqual(['main', 'added'])

    // Drop and reconnect inside the 60s window still catches up via replayed ready.
    vi.advanceTimersByTime(5000)
    await act(async () => {
      fake.emit({ type: 'end' })
      fake.setState('reconnecting')
      renderer?.update(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(Harness, { connected: false })
        )
      )
    })
    await flush()
    await act(async () => {
      fake.setState('connected')
      renderer?.update(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(Harness, { connected: true })
        )
      )
    })
    await flush()
    await act(async () => {
      fake.emit({ type: 'ready', subscriptionId: 'sub-2' })
    })
    await flush()
    expect(fake.methods).toEqual(['worktree.ps', 'worktree.ps'])
  })

  it('fetches once on mount when cached rows are past the 60s stale window', async () => {
    const key = hostWorktreeCatalogKey('host-1')
    queryClient.setQueryData(
      key,
      { snapshotId: null, worktrees: [makeRow('stale')] },
      { updatedAt: Date.now() - NEW_WORKSPACE_ROWS_STALE_MS - 1 }
    )
    const fake = makeFakeClient()
    function Harness() {
      useHostWorktreeRows(fake.client, true, 'host-1')
      return null
    }

    await act(async () => {
      renderer = create(
        createElement(QueryClientProvider, { client: queryClient }, createElement(Harness))
      )
    })
    await flush()
    expect(fake.methods).toEqual(['worktree.ps'])
  })
})
