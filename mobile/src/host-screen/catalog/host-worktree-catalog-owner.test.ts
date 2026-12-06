import { QueryObserver } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { WORKTREE_PS_PAGES_RUNTIME_CAPABILITY } from '../../../../src/shared/worktree/catalog/worktree-catalog-pages'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { hostObserverOptions } from '../../query/host-query'
import { createOrcaQueryClient } from '../../query/orca-query-client'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { pageConnectionStamp } from '../../worktree/catalog/worktree-page-capability'
import type { WorktreeCatalogSnapshot } from '../../worktree/catalog/worktree-catalog-snapshot-client'
import {
  HOST_LIST_TARGET,
  hostedHostWorktreeCatalogQuery,
  NO_HOST_LIST_INPUT
} from './host-worktree-catalog-query'
import { recoverHostWorktreeCatalog } from './host-worktree-catalog-recovery'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))

it.each([
  ['active first', 'clientless'],
  ['active first', 'stale client'],
  ['disabled first', 'clientless'],
  ['disabled first', 'stale client']
] as const)(
  'owns one recovery with %s and a later %s observer overwrite',
  async (order, disabled) => {
    const cache = createOrcaQueryClient()
    const hostId = 'shared-host'
    const sent: unknown[] = []
    const stale = createFakeRpcClient()
    let respond: ((reply: RpcResponse) => void) | undefined
    let hold = false
    const refusal: RpcResponse = {
      id: 'catalog',
      ok: false,
      error: { code: 'page_undeliverable', message: 'fixture refusal' }
    }
    const client: RpcClient = {
      ...createFakeRpcClient(),
      getShellHostStatus: () => null,
      sendRequest: async (method, params) => {
        if (method === 'status.get') {
          return rpcSuccess('status', { capabilities: [WORKTREE_PS_PAGES_RUNTIME_CAPABILITY] })
        }
        sent.push(params)
        return hold
          ? new Promise((resolve) => {
              respond = resolve
            })
          : refusal
      }
    }
    const optionsFor = (owner: RpcClient | null) =>
      hostObserverOptions(
        hostedHostWorktreeCatalogQuery,
        owner,
        hostId,
        HOST_LIST_TARGET,
        NO_HOST_LIST_INPUT
      )
    const activeOptions = optionsFor(client)
    const inactiveOptions = {
      ...optionsFor(disabled === 'clientless' ? null : stale),
      enabled: false
    }
    const scope = JSON.stringify([hostId, HOST_LIST_TARGET, 'host-list'])
    const coverage = {
      current: [],
      lastStored: [],
      unknown: [],
      registrations: [],
      overflow: false
    }
    const listing = {
      mode: 'paged' as const,
      enumerated: 0,
      totalCount: 0,
      truncated: false,
      coverage
    }
    const snapshot: WorktreeCatalogSnapshot = {
      snapshotId: 'held',
      worktrees: [],
      paged: { connection: pageConnectionStamp(client), runtimeId: 'runtime-a', scope },
      listing,
      history: { scope, identity: 'held-proof', updatedAt: 1, worktrees: [], listing }
    }
    cache.setQueryData(activeOptions.queryKey, snapshot)
    const active = new QueryObserver(cache, activeOptions)
    const inactive = new QueryObserver(cache, inactiveOptions)
    const observers = order === 'active first' ? [active, inactive] : [inactive, active]
    const unsubscribe = observers.map((observer) => observer.subscribe(() => {}))
    const onStart = cache.getQueryCache().subscribe((event) => {
      // In the actual dependency the disabled observer can overwrite options during fetch dispatch.
      if (hold && event.type === 'updated' && event.action.type === 'fetch') {
        inactive.setOptions(inactiveOptions)
      }
    })
    const recover = (owner = client) =>
      recoverHostWorktreeCatalog(cache, hostId, owner, { intent: 'retry', fresh: true }, () => true)
    try {
      await active.refetch()
      expect(sent).toEqual([expect.objectContaining({ afterSnapshotId: 'held' })])
      expect(active.getCurrentResult().error).toMatchObject({ code: 'page_undeliverable' })
      inactive.setOptions(inactiveOptions)
      expect(
        cache.getQueryCache().find({ queryKey: activeOptions.queryKey })?.meta?.hostClient
      ).toBe(disabled === 'clientless' ? undefined : stale)

      hold = true
      const recovery = recover()
      const repeat = recover()
      await vi.waitFor(() => expect(respond).toBeDefined(), { timeout: 500 })
      expect(sent).toEqual([
        expect.objectContaining({ afterSnapshotId: 'held' }),
        expect.objectContaining({ afterSnapshotId: null })
      ])
      respond?.(refusal)
      await expect(recovery).resolves.toMatchObject({ hostId })
      await expect(repeat).resolves.toBeUndefined()
      expect(active.getCurrentResult().data).toBe(snapshot)
      expect(active.getCurrentResult().data?.history).toBe(snapshot.history)
      inactive.setOptions(inactiveOptions)
      await cache.invalidateQueries({ queryKey: activeOptions.queryKey, exact: true })
      await expect(recover(stale)).resolves.toBeUndefined()
      expect(sent).toHaveLength(2)
      expect(stale.requests).toHaveLength(0)

      const removed = recover()
      cache.removeQueries({ queryKey: activeOptions.queryKey, exact: true })
      await expect(removed).resolves.toBeUndefined()
      expect(sent).toHaveLength(2)
    } finally {
      onStart()
      unsubscribe.forEach((stop) => stop())
      cache.clear()
    }
  }
)
