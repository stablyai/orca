// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { CUTOVER_RETRY_DELAY_MS } from '../../query/host-query-errors'
import { createOrcaQueryClient } from '../../query/orca-query-client'
import { LogicalClientCutoverError } from '../../transport/connection/logical-client-cutover-error'
import { createStableLogicalRpcClient } from '../../transport/connection/stable-logical-rpc-client'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useHostScreenState } from '../use-host-screen-state'
import { hostWorktreeCatalogKey } from './host-worktree-catalog-query'
import { useHostWorktreeCatalog } from './use-host-worktree-catalog'

const platform = vi.hoisted(() => ({ OS: 'ios' }))
vi.mock('react-native', () => ({ Platform: platform, AppState: {} }))
vi.mock('expo-router', () => ({ useFocusEffect: () => {} }))

const CAPABILITIES: string[] = []
const noSettings = async () => {}

function Screen({
  hostId,
  client,
  useCatalog = useHostWorktreeCatalog
}: {
  hostId: string
  client: RpcClient
  useCatalog?: typeof useHostWorktreeCatalog
}) {
  const state = useHostScreenState(hostId)
  const catalog = useCatalog({
    hostId,
    client,
    connState: 'connected',
    embedded: false,
    hostCapabilities: CAPABILITIES,
    hostStatusReadable: true,
    sidebarFeed: null,
    state,
    syncViewSettingsFromDesktop: noSettings
  })
  return (
    <>
      <button aria-label="Pull" onClick={catalog.onRefresh} />
      <output
        data-source={state.worktreeDisplay.source}
        data-history={state.lastKnownWorktrees.length}
        data-error={state.worktreeDisplay.failure?.code ?? ''}
      >
        {state.worktrees.map((row) => row.displayName).join(',')}
      </output>
    </>
  )
}

function row(name: string) {
  return {
    worktreeId: `seed::/${name}`,
    repoId: 'seed',
    repo: 'Seed',
    displayName: name,
    path: `/${name}`,
    branch: 'main',
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null
  }
}

it('paints the native prefix only while its own cold full read is pending', async () => {
  vi.useFakeTimers()
  const queryClient = createOrcaQueryClient()
  const first = createFakeRpcClient()
  const second = createFakeRpcClient()
  const third = createFakeRpcClient()
  const container = document.createElement('div')
  const root = createRoot(container)
  const render = (hostId: string, client: RpcClient) =>
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Screen hostId={hostId} client={client} />
        </QueryClientProvider>
      )
    })
  const answer = async (respond: () => void) => {
    await act(async () => {
      respond()
      await vi.advanceTimersByTimeAsync(1)
    })
  }
  const facts = () => {
    const output = container.querySelector('output')
    return {
      source: output?.getAttribute('data-source'),
      history: output?.getAttribute('data-history'),
      error: output?.getAttribute('data-error') ?? ''
    }
  }
  const params = (client: typeof first) => client.requests.map(({ args }) => args[1])
  try {
    await render('first', first)
    expect(params(first)).toEqual([expect.objectContaining({ limit: 10_000 }), { limit: 60 }])
    await answer(() =>
      first.requests[1]?.resolve(
        rpcSuccess('prefix', { snapshotId: 'p', worktrees: [row('prefix only')] })
      )
    )
    expect(container.textContent).toBe('prefix only')
    expect(facts()).toMatchObject({ source: 'transient', history: '0', error: '' })
    expect(queryClient.getQueryData(hostWorktreeCatalogKey('first'))).toBeUndefined()
    await answer(() => container.querySelector('button')?.click())
    expect(params(first)).toEqual([expect.objectContaining({ limit: 10_000 }), { limit: 60 }])
    expect(container.textContent).toBe('prefix only')
    await answer(() => first.requests[0]?.reject(new Error('seeded ordinary failure')))
    expect(params(first)).toHaveLength(2)
    expect(container.textContent).toBe('')
    expect(facts()).toMatchObject({ source: 'restored', history: '0', error: 'network_error' })

    await render('second', second)
    expect(params(second)).toHaveLength(2)
    await render('third', third)
    expect(params(third)).toHaveLength(2)
    await answer(() =>
      second.requests[1]?.resolve(
        rpcSuccess('late-switch', { snapshotId: 'f', worktrees: [row('wrong host')] })
      )
    )
    expect(container.textContent).toBe('')
    await answer(() =>
      third.requests[0]?.resolve(
        rpcSuccess('full', { snapshotId: 'f', worktrees: [row('full only')] })
      )
    )
    await answer(() =>
      third.requests[1]?.resolve(
        rpcSuccess('late-prefix', { snapshotId: 'p', worktrees: [row('too late')] })
      )
    )
    expect(container.textContent).toBe('full only')
    expect(facts()).toMatchObject({ source: 'legacy', history: '1', error: '' })

    const outgoing = createFakeRpcClient()
    const replacement = createFakeRpcClient()
    await render('same-host', outgoing)
    await answer(() =>
      outgoing.requests[1]?.resolve(
        rpcSuccess('old-prefix', { snapshotId: 'old-prefix', worktrees: [row('old prefix')] })
      )
    )
    expect(container.textContent).toBe('old prefix')
    await render('same-host', replacement)
    expect(params(replacement)).toEqual([expect.objectContaining({ limit: 10_000 }), { limit: 60 }])
    expect(container.textContent).toBe('')
    await answer(() =>
      outgoing.requests[0]?.resolve(
        rpcSuccess('old-full', { snapshotId: 'old-full', worktrees: [row('old full')] })
      )
    )
    expect(container.textContent).toBe('')
    await answer(() =>
      replacement.requests[0]?.resolve(
        rpcSuccess('replacement-full', {
          snapshotId: 'replacement-full',
          worktrees: [row('new full')]
        })
      )
    )
    expect(container.textContent).toBe('new full')

    const unmounted = createFakeRpcClient()
    await render('unmounted', unmounted)
    expect(params(unmounted)).toHaveLength(2)
    const options = unmounted.requests[1]?.args[2]
    await act(() => root.render(null))
    expect(options).toMatchObject({ signal: { aborted: true } })
    await answer(() =>
      unmounted.requests[1]?.resolve(
        rpcSuccess('late-unmount', { snapshotId: 'p', worktrees: [row('unmounted')] })
      )
    )
    expect(container.textContent).toBe('')
    expect(queryClient.getQueryData(hostWorktreeCatalogKey('unmounted'))).toBeUndefined()
  } finally {
    await act(() => root.unmount())
    queryClient.clear()
    vi.useRealTimers()
  }
})

it.each(['ios', 'web'])(
  'revalidates a warm %s catalog when Pull crosses a migration',
  async (os) => {
    platform.OS = os
    vi.resetModules()
    const { useHostWorktreeCatalog: useCatalog } = await import('./use-host-worktree-catalog')
    vi.useFakeTimers()
    const queryClient = createOrcaQueryClient()
    const previous = createFakeRpcClient()
    const next = createFakeRpcClient()
    const client = createStableLogicalRpcClient(previous, 'relay')
    const container = document.createElement('div')
    const root = createRoot(container)
    const key = hostWorktreeCatalogKey('host')
    const fullReads = (session: typeof previous) =>
      session.requests.filter(
        ({ method, args: [, params] }) =>
          method === 'worktree.ps' &&
          !!params &&
          typeof params === 'object' &&
          'limit' in params &&
          params.limit === 10_000
      )
    try {
      await act(() => {
        root.render(
          <QueryClientProvider client={queryClient}>
            <Screen hostId="host" client={client} useCatalog={useCatalog} />
          </QueryClientProvider>
        )
      })
      await act(async () => {
        fullReads(previous)[0]!.resolve(
          rpcSuccess('old', { snapshotId: 'old', worktrees: [row('old row')] })
        )
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(container.textContent).toBe('old row')
      await act(async () => {
        container.querySelector('button')?.click()
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(fullReads(previous)).toHaveLength(2)
      await act(async () => {
        await client.migrateTo(next, 'lan')
        fullReads(previous)[1]!.reject(new Error('physical session retired'))
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(client.getGeneration()).toBe(2)
      expect(queryClient.getQueryState(key)?.fetchFailureReason).toBeInstanceOf(
        LogicalClientCutoverError
      )
      expect(container.textContent).toBe('old row')
      await act(() => vi.advanceTimersByTimeAsync(CUTOVER_RETRY_DELAY_MS))
      expect(fullReads(next)).toHaveLength(1)
      await act(async () => {
        fullReads(next)[0]!.resolve(
          rpcSuccess('new', { snapshotId: 'new', worktrees: [row('revalidated row')] })
        )
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(container.textContent).toBe('revalidated row')
      expect(queryClient.getQueryState(key)).toMatchObject({
        status: 'success',
        fetchStatus: 'idle'
      })
      expect(fullReads(previous)).toHaveLength(2)
      expect(fullReads(next)).toHaveLength(1)
    } finally {
      await act(() => root.unmount())
      queryClient.clear()
      client.close()
      vi.useRealTimers()
      platform.OS = 'ios'
    }
  }
)
