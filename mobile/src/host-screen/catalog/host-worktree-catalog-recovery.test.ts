import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import {
  WORKTREE_PS_PAGE_MAX_BYTES,
  WORKTREE_PS_PAGES_RUNTIME_CAPABILITY
} from '../../../../src/shared/worktree/catalog/worktree-catalog-pages'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { hostObserverOptions } from '../../query/host-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { pageConnectionStamp } from '../../worktree/catalog/worktree-page-capability'
import type { WorktreeCatalogSnapshot } from '../../worktree/catalog/worktree-catalog-snapshot-client'
import {
  HOST_LIST_TARGET,
  hostedHostWorktreeCatalogQuery,
  NO_HOST_LIST_INPUT
} from './host-worktree-catalog-query'
import { readHostedWorktreeCatalogSnapshot } from '../../worktree/catalog/worktree-catalog-page-read'
import {
  WorktreeCatalogReadError,
  isTerminalWorktreeCatalogError
} from '../../worktree/catalog/worktree-catalog-read-error'
import { canRetryHostCatalogFailure, hostCatalogFailure } from './host-worktree-display'
import { recoverHostWorktreeCatalog } from './host-worktree-catalog-recovery'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))

it.each([false, true])(
  'owns one fresh full request while preserving prior proof (paged: %s)',
  async (paged) => {
    const cache = new QueryClient()
    const hostId = 'seeded'
    const capability = paged ? [WORKTREE_PS_PAGES_RUNTIME_CAPABILITY] : []
    const coverage = {
      current: [],
      lastStored: [],
      unknown: [],
      registrations: [],
      overflow: false
    }
    const full = paged
      ? {
          snapshotId: 'new',
          worktrees: [],
          totalCount: 0,
          enumerated: 0,
          truncated: false,
          coverage,
          page: { done: true, maxBytes: WORKTREE_PS_PAGE_MAX_BYTES }
        }
      : { snapshotId: 'new', worktrees: [] }
    const sent: unknown[] = []
    let answer: 'broken' | 'waiting' | 'repaired' = 'broken'
    let notifyWait = () => {}
    const client: RpcClient = {
      ...createFakeRpcClient(),
      getShellHostStatus: () => null,
      sendRequest: async (method, params, options) => {
        if (method === 'status.get') {
          return rpcSuccess('status', { capabilities: capability })
        }
        sent.push(params)
        if (answer === 'waiting') {
          return new Promise<RpcResponse>((_resolve, reject) => {
            options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
              once: true
            })
            notifyWait()
          })
        }
        return answer === 'repaired'
          ? rpcSuccess('catalog', full)
          : {
              id: 'catalog',
              ok: false,
              error: { code: 'invalid_response', message: 'seeded problem' }
            }
      }
    }
    const options = hostObserverOptions(
      hostedHostWorktreeCatalogQuery,
      client,
      hostId,
      HOST_LIST_TARGET,
      NO_HOST_LIST_INPUT
    )
    const connection = pageConnectionStamp(client)
    const scope = JSON.stringify([hostId, HOST_LIST_TARGET, 'host-list'])
    const previous: WorktreeCatalogSnapshot = {
      snapshotId: 'held',
      worktrees: [],
      ...(paged
        ? { paged: { connection, runtimeId: 'runtime-a', scope } }
        : {
            legacy: { connection, authority: connection, scope }
          })
    }
    cache.setQueryData(options.queryKey, previous)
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
      await observer.refetch()
      expect(observer.getCurrentResult().error).toMatchObject({ code: 'invalid_response' })
      expect(sent[0]).toMatchObject({ afterSnapshotId: 'held' })
      sent.length = 0

      await retry()
      expect(sent).toEqual([expect.objectContaining({ afterSnapshotId: null })])
      expect(observer.getCurrentResult().data).toBe(previous)
      expect(observer.getCurrentResult().error).toMatchObject({ code: 'invalid_response' })
      await cache.invalidateQueries({ queryKey: options.queryKey, exact: true })
      expect(sent).toHaveLength(1)

      answer = 'waiting'
      const started = new Promise<void>((resolve) => {
        notifyWait = resolve
      })
      const owner = retry()
      const joined = retry()
      await started
      expect(sent).toHaveLength(2)
      await cache.cancelQueries({ queryKey: options.queryKey, exact: true })
      await expect(owner).resolves.toBeUndefined()
      await expect(joined).resolves.toBeUndefined()
      await cache.invalidateQueries({ queryKey: options.queryKey, exact: true })
      expect(sent).toHaveLength(2)

      answer = 'repaired'
      await expect(retry()).resolves.toMatchObject({ hostId, connection })
      expect(sent).toHaveLength(3)
      expect(observer.getCurrentResult().data?.snapshotId).toBe('new')
    } finally {
      stop()
      cache.clear()
    }
  }
)

it('keeps manual notice eligibility distinct from the automatic terminal decision', () => {
  for (const code of [
    'invalid_response',
    'page_internal',
    'page_bound_internal',
    'page_undeliverable'
  ]) {
    const error = new WorktreeCatalogReadError(code)
    expect(isTerminalWorktreeCatalogError(error)).toBe(true)
    expect(canRetryHostCatalogFailure(hostCatalogFailure(error, code))).toBe(true)
  }
  for (const code of [
    'page_owner_required',
    'page_row_too_large',
    'page_envelope_too_large',
    'page_limit_capacity',
    'page_reply_over_budget',
    'page_catalog_too_large',
    'invalid_argument',
    'legacy_reply_too_large'
  ]) {
    const error = new WorktreeCatalogReadError(code)
    expect(isTerminalWorktreeCatalogError(error)).toBe(true)
    expect(canRetryHostCatalogFailure(hostCatalogFailure(error, code))).toBe(false)
  }
  const unknown = new WorktreeCatalogReadError('unknown_wire_code', false)
  const uncertainLegacy = new WorktreeCatalogReadError('legacy_reply_too_large', true)
  expect(canRetryHostCatalogFailure(hostCatalogFailure(unknown, unknown.code))).toBe(false)
  expect(
    canRetryHostCatalogFailure(hostCatalogFailure(uncertainLegacy, uncertainLegacy.code))
  ).toBe(true)
})

it.each([
  ['runtime_timeout', 'runtime_timeout'],
  ['remote_runtime_unavailable', 'remote_runtime_unavailable'],
  ['', 'request_failed']
])(
  'preserves Retry for a nonterminal catalog refusal with wire code %j',
  async (wireCode, code) => {
    const client: RpcClient = {
      ...createFakeRpcClient(),
      getShellHostStatus: () => null,
      sendRequest: async (method) =>
        method === 'status.get'
          ? rpcSuccess('status', {
              capabilities: wireCode ? [WORKTREE_PS_PAGES_RUNTIME_CAPABILITY] : []
            })
          : { id: 'catalog', ok: false, error: { code: wireCode, message: 'Seeded refusal' } }
    }
    const failure = await readHostedWorktreeCatalogSnapshot(client, undefined).catch(
      (error: unknown) => error
    )
    expect(failure).toMatchObject({ code })
    expect(isTerminalWorktreeCatalogError(failure)).toBe(false)
    expect(canRetryHostCatalogFailure(hostCatalogFailure(failure, code))).toBe(true)
  }
)
