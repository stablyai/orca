import { QueryObserver } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { WORKTREE_PS_PAGES_RUNTIME_CAPABILITY } from '../../../../src/shared/worktree/catalog/worktree-catalog-pages'
import { RUNTIME_RPC_REPLY_STAGED_CODE } from '../../../../src/shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { hostObserverOptions } from '../../query/host-query'
import { createOrcaQueryClient } from '../../query/orca-query-client'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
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
  ['unpaged', 'invalid_response'],
  ['staged', 'page_reply_over_budget']
] as const)(
  'keeps history on a fresh %s anomaly and renegotiates only on a later action',
  async (anomaly, code) => {
    const cache = createOrcaQueryClient()
    const hostId = 'seeded'
    const replies: { method: string; params: unknown }[] = []
    let legacy = false
    const client: RpcClient = {
      ...createFakeRpcClient(),
      getShellHostStatus: () => null,
      sendRequest: async (method, params) => {
        replies.push({ method, params })
        if (method === 'status.get') {
          return rpcSuccess('status', {
            capabilities: legacy ? [] : [WORKTREE_PS_PAGES_RUNTIME_CAPABILITY]
          })
        }
        return legacy || anomaly === 'unpaged'
          ? rpcSuccess('catalog', { snapshotId: 'confirmed', worktrees: [] })
          : {
              id: 'catalog',
              ok: false,
              error: { code: RUNTIME_RPC_REPLY_STAGED_CODE, message: 'seeded staging' }
            }
      }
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
      totalCount: 0,
      enumerated: 0,
      truncated: false,
      coverage
    }
    const held: WorktreeCatalogSnapshot = {
      snapshotId: 'held',
      worktrees: [],
      paged: { connection: pageConnectionStamp(client), runtimeId: 'runtime-a', scope },
      listing,
      history: { identity: 'held-history', scope, updatedAt: 1, worktrees: [], listing }
    }
    const options = hostObserverOptions(
      hostedHostWorktreeCatalogQuery,
      client,
      hostId,
      HOST_LIST_TARGET,
      NO_HOST_LIST_INPUT
    )
    cache.setQueryData(options.queryKey, held)
    const observer = new QueryObserver(cache, options)
    const stop = observer.subscribe(() => {})
    const retry = () =>
      recoverHostWorktreeCatalog(
        cache,
        hostId,
        client,
        { intent: 'retry', fresh: true },
        () => true
      )
    try {
      await retry()
      expect(observer.getCurrentResult().error).toMatchObject({ code })
      expect(observer.getCurrentResult().data).toBe(held)
      expect(observer.getCurrentResult().data?.history).toBe(held.history)
      expect(replies).toEqual([
        { method: 'status.get', params: undefined },
        {
          method: 'worktree.ps',
          params: expect.objectContaining({ page: expect.any(Object), afterSnapshotId: null })
        }
      ])
      legacy = true
      await retry()
      expect(observer.getCurrentResult().data).toMatchObject({
        snapshotId: 'confirmed',
        listing: { mode: 'legacy' }
      })
      expect(replies.slice(2)).toEqual([
        { method: 'status.get', params: undefined },
        {
          method: 'worktree.ps',
          params: { limit: 10_000, afterSnapshotId: null, acceptRowDelta: true }
        }
      ])
    } finally {
      stop()
      cache.clear()
    }
  }
)
