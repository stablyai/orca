import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { RepoIconFetchQueue } from './repo-icon-fetch-queue'
import { useHostRepoIconDataUrls } from './use-host-repo-icon-data-urls'

type FakeClientControls = {
  client: RpcClient
  emitState: (next: ConnectionState) => void
}

function makeFakeClient(
  sendRequest: RpcClient['sendRequest'],
  initialState: ConnectionState = 'connected'
): FakeClientControls {
  let state: ConnectionState = initialState
  const listeners = new Set<(next: ConnectionState) => void>()
  const client: RpcClient = {
    sendRequest,
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    getLastInboundAt: () => null,
    onStateChange: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    notifyForeground: () => {},
    close: () => {}
  }
  return {
    client,
    emitState: (next) => {
      state = next
      listeners.forEach((listener) => listener(next))
    }
  }
}

const flush = async () => {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

const okIcons = (icons: { id: string; dataUrl: string | null }[]): RpcResponse => ({
  id: '1',
  ok: true,
  result: { icons }
})

const failedRpc = (): RpcResponse => ({
  id: '1',
  ok: false,
  error: { code: 'internal_error', message: 'timeout' }
})

const unavailableRpc = (): RpcResponse => ({
  id: '1',
  ok: false,
  error: { code: 'method_not_found', message: 'unknown method' }
})

function readRequestedIds(params: unknown): string[] {
  if (typeof params !== 'object' || params === null || !('ids' in params)) {
    throw new Error('Expected params.ids')
  }
  const { ids } = params
  if (!Array.isArray(ids) || !ids.every((id): id is string => typeof id === 'string')) {
    throw new Error('Expected params.ids string[]')
  }
  return ids
}

describe('useHostRepoIconDataUrls', () => {
  let renderer: ReactTestRenderer | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-01T00:00:00Z'))
  })

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = undefined
    vi.useRealTimers()
  })

  it('retries answered null icons after 5m cooldown, caps at 3 attempts, and caches recovered data URLs', async () => {
    const requestedBatches: string[][] = []
    let answerForA: string | null = null
    const { client } = makeFakeClient(async (_method, params) => {
      const ids = readRequestedIds(params)
      requestedBatches.push(ids)
      return okIcons(
        ids.map((id) => ({
          id,
          dataUrl: id === 'icon-a' ? answerForA : null
        }))
      )
    })

    let latest: ReadonlyMap<string, string | null> = new Map()
    function Harness({ ids, refresh }: { ids: readonly string[]; refresh?: number }) {
      latest = useHostRepoIconDataUrls(client, ids, refresh)
      return null
    }

    await act(async () => {
      renderer = create(createElement(Harness, { ids: ['icon-a', 'icon-dead'], refresh: 0 }))
    })
    await flush()
    expect(requestedBatches).toEqual([['icon-a', 'icon-dead']])

    // Before 5m cooldown: no retry.
    vi.advanceTimersByTime(4 * 60_000)
    await act(async () => {
      renderer!.update(createElement(Harness, { ids: ['icon-a', 'icon-dead'], refresh: 0 }))
    })
    await flush()
    expect(requestedBatches).toHaveLength(1)

    // After 5m cooldown (attempt 2): icon-a recovers; icon-dead still null.
    answerForA = 'data:image/png;base64,RECOVERED'
    vi.advanceTimersByTime(60_000)
    await act(async () => {
      renderer!.update(createElement(Harness, { ids: ['icon-a', 'icon-dead'], refresh: 0 }))
    })
    await flush()
    expect(requestedBatches).toEqual([
      ['icon-a', 'icon-dead'],
      ['icon-a', 'icon-dead']
    ])
    expect(latest.get('icon-a')).toBe('data:image/png;base64,RECOVERED')

    // After another 5m cooldown (attempt 3): only icon-dead retries; cached icon-a is not re-requested.
    vi.advanceTimersByTime(5 * 60_000)
    await act(async () => {
      renderer!.update(createElement(Harness, { ids: ['icon-a', 'icon-dead'], refresh: 0 }))
    })
    await flush()
    expect(requestedBatches).toEqual([
      ['icon-a', 'icon-dead'],
      ['icon-a', 'icon-dead'],
      ['icon-dead']
    ])

    // After 3 total attempts, automatic retries stop even after another cooldown.
    vi.advanceTimersByTime(10 * 60_000)
    await act(async () => {
      renderer!.update(createElement(Harness, { ids: ['icon-a', 'icon-dead'], refresh: 0 }))
    })
    await flush()
    expect(requestedBatches).toHaveLength(3)

    // A changed icon arrives under a new content-hash id and loads immediately.
    await act(async () => {
      renderer!.update(createElement(Harness, { ids: ['icon-a', 'icon-new'], refresh: 0 }))
    })
    await flush()
    expect(requestedBatches[3]).toEqual(['icon-new'])
  })

  it('enforces 60s cooldown and 3-attempt cap on transport failures', async () => {
    const requestedBatches: string[][] = []
    const { client } = makeFakeClient(async (_method, params) => {
      requestedBatches.push(readRequestedIds(params))
      return failedRpc()
    })

    function Harness({ ids }: { ids: readonly string[] }) {
      useHostRepoIconDataUrls(client, ids)
      return null
    }

    await act(async () => {
      renderer = create(createElement(Harness, { ids: ['icon-t'] }))
    })
    await flush()
    expect(requestedBatches).toHaveLength(1)

    // Rerender inside 60s cooldown does not hammer the host.
    vi.advanceTimersByTime(30_000)
    await act(async () => {
      renderer!.update(createElement(Harness, { ids: ['icon-t'] }))
    })
    await flush()
    expect(requestedBatches).toHaveLength(1)

    // Attempt 2 at 60s, attempt 3 at 120s, then capped.
    vi.advanceTimersByTime(30_000)
    await act(async () => {
      renderer!.update(createElement(Harness, { ids: ['icon-t'] }))
    })
    await flush()
    expect(requestedBatches).toHaveLength(2)

    vi.advanceTimersByTime(60_000)
    await act(async () => {
      renderer!.update(createElement(Harness, { ids: ['icon-t'] }))
    })
    await flush()
    expect(requestedBatches).toHaveLength(3)

    vi.advanceTimersByTime(10 * 60_000)
    await act(async () => {
      renderer!.update(createElement(Harness, { ids: ['icon-t'] }))
    })
    await flush()
    expect(requestedBatches).toHaveLength(3)
  })

  it('resets retry caps on manual refresh and host reconnect while preserving cached icons', async () => {
    const requestedBatches: string[][] = []
    let failCount = 0
    const { client, emitState } = makeFakeClient(async (_method, params) => {
      const ids = readRequestedIds(params)
      requestedBatches.push(ids)
      return okIcons(
        ids.map((id) => {
          if (id === 'icon-ok') {
            return { id, dataUrl: 'data:image/png;base64,OK' }
          }
          failCount += 1
          return {
            id,
            dataUrl: failCount >= 4 ? `data:image/png;base64,RETRY-${failCount}` : null
          }
        })
      )
    })

    let latest: ReadonlyMap<string, string | null> = new Map()
    function Harness({ ids, refresh }: { ids: readonly string[]; refresh: number }) {
      latest = useHostRepoIconDataUrls(client, ids, refresh)
      return null
    }

    // Exhaust 3 attempts on icon-retry; icon-ok succeeds on attempt 1.
    await act(async () => {
      renderer = create(createElement(Harness, { ids: ['icon-ok', 'icon-retry'], refresh: 0 }))
    })
    await flush()
    vi.advanceTimersByTime(5 * 60_000)
    await act(async () => {
      renderer!.update(createElement(Harness, { ids: ['icon-ok', 'icon-retry'], refresh: 0 }))
    })
    await flush()
    vi.advanceTimersByTime(5 * 60_000)
    await act(async () => {
      renderer!.update(createElement(Harness, { ids: ['icon-ok', 'icon-retry'], refresh: 0 }))
    })
    await flush()
    expect(requestedBatches).toEqual([['icon-ok', 'icon-retry'], ['icon-retry'], ['icon-retry']])
    expect(latest.get('icon-ok')).toBe('data:image/png;base64,OK')
    expect(latest.get('icon-retry')).toBeUndefined()

    // Manual refresh immediately retries icon-retry (not icon-ok) even before cooldown.
    await act(async () => {
      renderer!.update(createElement(Harness, { ids: ['icon-ok', 'icon-retry'], refresh: 1 }))
    })
    await flush()
    expect(requestedBatches[3]).toEqual(['icon-retry'])
    expect(latest.get('icon-ok')).toBe('data:image/png;base64,OK')
    expect(latest.get('icon-retry')).toBe('data:image/png;base64,RETRY-4')

    // Reconnect clears retry cap/cooldown for a newly failing icon without re-asking cached ones.
    failCount = 0
    await act(async () => {
      renderer!.update(
        createElement(Harness, { ids: ['icon-ok', 'icon-retry', 'icon-reconn'], refresh: 1 })
      )
    })
    await flush()
    expect(requestedBatches[4]).toEqual(['icon-reconn'])

    failCount = 4
    await act(async () => {
      emitState('reconnecting')
      emitState('connected')
    })
    await flush()
    expect(requestedBatches[5]).toEqual(['icon-reconn'])
    expect(latest.get('icon-reconn')).toBe('data:image/png;base64,RETRY-5')
  })

  it('requeues a stale in-flight failure when manual refresh happens mid-request', async () => {
    const requestedBatches: string[][] = []
    let resolveFirst: ((response: RpcResponse) => void) | undefined
    const { client } = makeFakeClient((_method, params) => {
      const ids = readRequestedIds(params)
      requestedBatches.push(ids)
      if (requestedBatches.length === 1) {
        return new Promise<RpcResponse>((resolve) => {
          resolveFirst = resolve
        })
      }
      return Promise.resolve(
        okIcons(ids.map((id) => ({ id, dataUrl: 'data:image/png;base64,FRESH' })))
      )
    })

    let latest: ReadonlyMap<string, string | null> = new Map()
    function Harness({ ids, refresh }: { ids: readonly string[]; refresh: number }) {
      latest = useHostRepoIconDataUrls(client, ids, refresh)
      return null
    }

    await act(async () => {
      renderer = create(createElement(Harness, { ids: ['icon-inflight'], refresh: 0 }))
    })
    expect(requestedBatches).toEqual([['icon-inflight']])

    // Manual refresh triggers while request 1 is still in flight.
    await act(async () => {
      renderer!.update(createElement(Harness, { ids: ['icon-inflight'], refresh: 1 }))
    })

    // Request 1 settles with a stale null; the hook immediately retries in the new epoch.
    await act(async () => {
      resolveFirst!(okIcons([{ id: 'icon-inflight', dataUrl: null }]))
    })
    await flush()
    expect(requestedBatches).toEqual([['icon-inflight'], ['icon-inflight']])
    expect(latest.get('icon-inflight')).toBe('data:image/png;base64,FRESH')
  })

  it('serializes multi-batch reads to one in-flight request, stops on unavailable, and isolates hosts', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const resolvers: (() => void)[] = []
    const batchesA: string[][] = []
    const hostA = makeFakeClient(async (_method, params) => {
      const ids = readRequestedIds(params)
      batchesA.push(ids)
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise<void>((resolve) => {
        resolvers.push(resolve)
      })
      inFlight -= 1
      return okIcons(ids.map((id) => ({ id, dataUrl: `data:image/png;base64,${id}` })))
    })

    const batchesB: string[][] = []
    const hostB = makeFakeClient(async (_method, params) => {
      batchesB.push(readRequestedIds(params))
      return unavailableRpc()
    })

    const manyIds = Array.from({ length: 40 }, (_, index) => `icon-${index}`)
    let latest: ReadonlyMap<string, string | null> = new Map()
    function Harness({ activeClient, ids }: { activeClient: RpcClient; ids: readonly string[] }) {
      latest = useHostRepoIconDataUrls(activeClient, ids)
      return null
    }

    await act(async () => {
      renderer = create(createElement(Harness, { activeClient: hostA.client, ids: manyIds }))
    })
    expect(maxInFlight).toBe(1)
    expect(resolvers).toHaveLength(1)
    expect(batchesA[0]).toHaveLength(16)

    while (resolvers.length > 0) {
      const next = resolvers.shift()!
      next()
      await flush()
    }
    expect(maxInFlight).toBe(1)
    expect(batchesA.map((batch) => batch.length)).toEqual([16, 16, 8])
    expect(latest.size).toBe(40)

    // Switching to hostB clears visible icons immediately and stops after unavailable.
    await act(async () => {
      renderer!.update(createElement(Harness, { activeClient: hostB.client, ids: manyIds }))
    })
    await flush()
    expect(latest.size).toBe(0)
    expect(batchesB).toHaveLength(1)

    vi.advanceTimersByTime(10 * 60_000)
    await act(async () => {
      renderer!.update(createElement(Harness, { activeClient: hostB.client, ids: [...manyIds] }))
    })
    await flush()
    expect(batchesB).toHaveLength(1)

    // Reconnecting hostB allows retrying unavailable in case the host upgraded.
    await act(async () => {
      hostB.emitState('disconnected')
      hostB.emitState('connected')
    })
    await flush()
    expect(batchesB).toHaveLength(2)
  })
  it('loads catalogs larger than 512 ids without starvation or 60s poll churn', async () => {
    const requestedBatches: string[][] = []
    const { client } = makeFakeClient(async (_method, params) => {
      const ids = readRequestedIds(params)
      requestedBatches.push(ids)
      return okIcons(ids.map((id) => ({ id, dataUrl: `data:image/png;base64,${id}` })))
    })

    const largeCatalog = Array.from({ length: 520 }, (_, index) => `icon-${index}`)
    let latest: ReadonlyMap<string, string | null> = new Map()
    function Harness({ ids }: { ids: readonly string[] }) {
      latest = useHostRepoIconDataUrls(client, ids)
      return null
    }

    await act(async () => {
      renderer = create(createElement(Harness, { ids: largeCatalog }))
    })
    for (let step = 0; step < 40; step += 1) {
      await flush()
    }
    expect(latest.size).toBe(520)
    expect(latest.get('icon-0')).toBe('data:image/png;base64,icon-0')
    expect(latest.get('icon-519')).toBe('data:image/png;base64,icon-519')
    const initialRequests = requestedBatches.length

    // Subsequent 60s poll with a new array reference does not re-fetch or evict active icons.
    vi.advanceTimersByTime(60_000)
    await act(async () => {
      renderer!.update(createElement(Harness, { ids: [...largeCatalog] }))
    })
    await flush()
    expect(requestedBatches).toHaveLength(initialRequests)
    expect(latest.size).toBe(520)
  })
})

describe('RepoIconFetchQueue cache bounds', () => {
  it('bounds inactive entries at maxTrackedIds while keeping active >maxTrackedIds catalogs intact', () => {
    const queue = new RepoIconFetchQueue({ batchSize: 2, maxTrackedIds: 3 })
    queue.sync(['a', 'b', 'c', 'd'], 0)
    const first = queue.takeNextBatch()!
    expect(first.ids).toEqual(['a', 'b'])
    queue.settleBatch(
      first,
      {
        kind: 'answered',
        icons: [
          { id: 'a', dataUrl: 'data:image/png;base64,A' },
          { id: 'b', dataUrl: 'data:image/png;base64,B' }
        ]
      },
      0
    )
    const second = queue.takeNextBatch()!
    expect(second.ids).toEqual(['c', 'd'])
    queue.settleBatch(
      second,
      {
        kind: 'answered',
        icons: [
          { id: 'c', dataUrl: 'data:image/png;base64,C' },
          { id: 'd', dataUrl: 'data:image/png;base64,D' }
        ]
      },
      0
    )

    expect([...queue.snapshotResolved().keys()]).toEqual(['a', 'b', 'c', 'd'])

    // Re-syncing the same >maxTrackedIds catalog enqueues nothing (no churn).
    expect(queue.sync(['a', 'b', 'c', 'd'], 60_000)).toBe(false)
    expect(queue.takeNextBatch()).toBeNull()

    // Shrinking the active catalog trims inactive entries back down to maxTrackedIds.
    expect(queue.sync(['b', 'c', 'd'], 120_000)).toBe(true)
    const resolved = queue.snapshotResolved()
    expect(resolved.size).toBe(3)
    expect(resolved.has('a')).toBe(false)
    expect([...resolved.keys()]).toEqual(['b', 'c', 'd'])
  })
})
