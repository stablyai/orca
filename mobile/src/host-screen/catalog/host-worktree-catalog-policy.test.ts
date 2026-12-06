import { QueryObserver } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { WORKTREE_PS_PAGES_RUNTIME_CAPABILITY } from '../../../../src/shared/worktree/catalog/worktree-catalog-pages'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { hostObserverOptions } from '../../query/host-query'
import { CUTOVER_RETRY_DELAY_MS } from '../../query/host-query-errors'
import { createOrcaQueryClient } from '../../query/orca-query-client'
import { createStableLogicalRpcClient } from '../../transport/connection/stable-logical-rpc-client'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { markRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { pageConnectionStamp } from '../../worktree/catalog/worktree-page-capability'
import {
  HOST_LIST_TARGET,
  hostedHostWorktreeCatalogQuery,
  nativeHostWorktreeCatalogQuery,
  NO_HOST_LIST_INPUT
} from './host-worktree-catalog-query'
import { recoverHostWorktreeCatalog } from './host-worktree-catalog-recovery'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))

it.each([
  { mode: 'native', eligible: false, attempts: 1 },
  { mode: 'native', eligible: true, attempts: 2 },
  { mode: 'web without shell', eligible: true, attempts: 2 },
  { mode: 'hosted shell', eligible: true, attempts: 1 }
])(
  'applies retry policy for $mode (recoverable delivery: $eligible)',
  async ({ mode, eligible, attempts }) => {
    const cache = createOrcaQueryClient()
    const error = new Error('seeded read error')
    const delivered = eligible ? markRpcDeliveryUnknown(error) : error
    const read = vi.fn<RpcClient['sendRequest']>(async (method) => {
      if (method === 'status.get') {
        return rpcSuccess('status', { capabilities: [WORKTREE_PS_PAGES_RUNTIME_CAPABILITY] })
      }
      throw delivered
    })
    const client: RpcClient = {
      ...createFakeRpcClient(),
      ...(mode === 'hosted shell' ? { getShellHostStatus: () => null } : {}),
      sendRequest: read
    }
    const query =
      mode === 'native' ? nativeHostWorktreeCatalogQuery : hostedHostWorktreeCatalogQuery
    const options = hostObserverOptions(query, client, 'host', HOST_LIST_TARGET, NO_HOST_LIST_INPUT)
    try {
      await expect(cache.fetchQuery(options)).rejects.toBe(delivered)
      expect(read.mock.calls.filter(([method]) => method === 'worktree.ps')).toHaveLength(attempts)
    } finally {
      cache.clear()
    }
  }
)

it.each(['non-shell', 'hosted', 'replaced', 'withdrawn', 'removed', 'stale answer'] as const)(
  'respects explicit recovery ownership across a cutover on %s',
  async (mode) => {
    vi.useFakeTimers()
    const cache = createOrcaQueryClient()
    const previous = createFakeRpcClient()
    const current = createFakeRpcClient()
    const replacement = createFakeRpcClient()
    const logical = createStableLogicalRpcClient(previous, 'relay')
    const client = mode === 'hosted' ? { ...logical, getShellHostStatus: () => null } : logical
    const optionsFor = (owner: RpcClient) =>
      hostObserverOptions(
        hostedHostWorktreeCatalogQuery,
        owner,
        'host',
        HOST_LIST_TARGET,
        NO_HOST_LIST_INPUT
      )
    const options = optionsFor(client)
    const held = { snapshotId: 'held', worktrees: [] }
    cache.setQueryData(options.queryKey, held)
    const observer = new QueryObserver(cache, options)
    const unsubscribe = observer.subscribe(() => {})
    const catalogReads = (transport: typeof previous) =>
      transport.requests.filter(({ method }) => method === 'worktree.ps')
    let owns = true
    try {
      const recovery = recoverHostWorktreeCatalog(
        cache,
        'host',
        client,
        { intent: 'retry', fresh: mode === 'hosted' },
        () => owns
      )
      await vi.advanceTimersByTimeAsync(1)
      if (mode === 'hosted') {
        previous.requests
          .find(({ method }) => method === 'status.get')!
          .resolve(rpcSuccess('status', { capabilities: [WORKTREE_PS_PAGES_RUNTIME_CAPABILITY] }))
        await vi.advanceTimersByTimeAsync(1)
      }
      expect(catalogReads(previous)).toHaveLength(1)
      await logical.migrateTo(current, 'lan')
      catalogReads(previous)[0]!.reject(new Error('retired transport'))
      await vi.advanceTimersByTimeAsync(1)
      if (mode === 'replaced') {
        observer.setOptions(optionsFor(replacement))
      } else if (mode === 'withdrawn') {
        owns = false
      } else if (mode === 'removed') {
        cache.removeQueries({ queryKey: options.queryKey, exact: true })
      }
      await vi.advanceTimersByTimeAsync(CUTOVER_RETRY_DELAY_MS)
      if (mode === 'non-shell' || mode === 'stale answer') {
        expect(catalogReads(current)).toHaveLength(1)
        if (mode === 'stale answer') {
          await logical.migrateTo(replacement, 'tailscale')
        }
        catalogReads(current)[0]!.resolve(rpcSuccess('new', { snapshotId: 'new', worktrees: [] }))
        if (mode === 'non-shell') {
          await expect(recovery).resolves.toMatchObject({ connection: pageConnectionStamp(client) })
          expect(cache.getQueryData(options.queryKey)).toMatchObject({ snapshotId: 'new' })
        } else {
          await expect(recovery).resolves.toBeUndefined()
        }
      } else {
        expect(current.requests).toHaveLength(0)
        await expect(recovery).resolves.toBeUndefined()
      }
      expect(catalogReads(previous)).toHaveLength(1)
      expect(replacement.requests).toHaveLength(0)
    } finally {
      unsubscribe()
      cache.clear()
      logical.close()
      vi.useRealTimers()
    }
  }
)
