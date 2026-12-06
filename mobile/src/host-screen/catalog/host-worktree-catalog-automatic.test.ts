// @vitest-environment happy-dom
import { QueryClient, QueryObserver, focusManager } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { hostObserverOptions } from '../../query/host-query'
import { retainHostEventRouter } from '../../query/host-event-router'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { pageConnectionStamp } from '../../worktree/catalog/worktree-page-capability'
import { WorktreeCatalogReadError } from '../../worktree/catalog/worktree-catalog-read-error'
import {
  HOST_LIST_POLL_MS,
  HOST_LIST_TARGET,
  hostedHostWorktreeCatalogQuery,
  NO_HOST_LIST_INPUT
} from './host-worktree-catalog-query'
import {
  canAutomaticallyReadHostCatalog,
  hostWorktreeCatalogLoad
} from './host-worktree-catalog-load'

import { recoverHostWorktreeCatalog } from './host-worktree-catalog-recovery'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))

it('blocks poll, focus, events and invalidation after an invalid delta and one invalid full read', async () => {
  vi.useFakeTimers()
  const querier = new QueryClient()
  querier.mount()
  let generation = 1
  const hostId = 'legacy-host'
  const fake = createFakeRpcClient({ getGeneration: () => generation })
  const sent: unknown[] = []
  let healthy = false
  const client: RpcClient = {
    ...fake,
    getShellHostStatus: () => null,
    sendRequest: async (method, params) => {
      if (method === 'status.get') {
        return rpcSuccess('status', { capabilities: [] })
      }
      expect(method).toBe('worktree.ps')
      sent.push(params)
      return rpcSuccess(
        'catalog',
        healthy
          ? { snapshotId: 'new', worktrees: [] }
          : { snapshotId: 'invalid', baseSnapshotId: 'base', rowsFromBase: [99] }
      )
    }
  }
  const options = hostObserverOptions(
    hostedHostWorktreeCatalogQuery,
    client,
    hostId,
    HOST_LIST_TARGET,
    NO_HOST_LIST_INPUT
  )
  const stamp = pageConnectionStamp(client)
  querier.setQueryData(options.queryKey, {
    snapshotId: 'base',
    worktrees: [],
    legacy: {
      connection: stamp,
      authority: stamp,
      scope: JSON.stringify([hostId, HOST_LIST_TARGET, 'host-list'])
    }
  })
  const observer = new QueryObserver(querier, {
    ...options,
    refetchInterval: () => canAutomaticallyReadHostCatalog(client, hostId) && HOST_LIST_POLL_MS
  })
  const off = observer.subscribe(() => {})
  const router = retainHostEventRouter(querier, hostId, client)
  const event = fake.streams.find(({ method }) => method === 'runtime.clientEvents.subscribe')
  try {
    await observer.refetch()
    expect(observer.getCurrentResult().error).toMatchObject({ code: 'invalid_response' })
    expect(sent).toEqual([
      expect.objectContaining({ afterSnapshotId: 'base' }),
      expect.objectContaining({ afterSnapshotId: null })
    ])

    await vi.advanceTimersByTimeAsync(2 * HOST_LIST_POLL_MS)
    expect(sent).toHaveLength(2)
    focusManager.setFocused(false)
    focusManager.setFocused(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toHaveLength(2)
    event?.emit({ type: 'worktreesChanged', repoId: 'seeded' })
    expect(querier.getQueryState(options.queryKey)?.isInvalidated).toBe(true)
    await vi.advanceTimersByTimeAsync(HOST_LIST_POLL_MS)
    expect(sent).toHaveLength(2)
    await querier.invalidateQueries({ queryKey: options.queryKey, exact: true })
    expect(sent).toHaveLength(2)

    healthy = true
    await recoverHostWorktreeCatalog(
      querier,
      hostId,
      client,
      { intent: 'pull', fresh: false },
      () => true
    )
    expect(observer.getCurrentResult().data).toMatchObject({ snapshotId: 'new' })
    expect(sent).toHaveLength(3)

    healthy = false
    await observer.refetch()
    expect(sent).toHaveLength(5)
    generation += 1
    healthy = true
    event?.emit({ type: 'worktreesChanged', repoId: 'seeded' })
    await vi.advanceTimersByTimeAsync(HOST_LIST_POLL_MS)
    expect(observer.getCurrentResult().data?.legacy?.connection).toBe(pageConnectionStamp(client))
    expect(sent).toHaveLength(6)
    healthy = false
    await observer.refetch()
    const oldClient = client
    const replacement = { ...oldClient }
    await recoverHostWorktreeCatalog(
      querier,
      hostId,
      replacement,
      { intent: 'retry', fresh: true },
      () => true
    )
    expect(sent).toHaveLength(8)
    expect(canAutomaticallyReadHostCatalog(oldClient, hostId)).toBe(false)
    expect(canAutomaticallyReadHostCatalog(replacement, hostId)).toBe(true)
  } finally {
    router.release()
    off()
    querier.unmount()
    querier.clear()
    focusManager.setFocused(undefined)
    vi.useRealTimers()
  }
})

it.each([
  ['page_undeliverable', undefined, false],
  ['page_limit_capacity', undefined, false],
  ['page_limit_time', true, true],
  ['page_busy', undefined, true],
  ['legacy_reply_too_large', true, true]
] as const)('uses the same authority guard for %s', (code, retryable, automatic) => {
  const client = createFakeRpcClient()
  const owner = pageConnectionStamp(client)
  const load = hostWorktreeCatalogLoad(client, 'paged-host')
  const error = new WorktreeCatalogReadError(code, retryable)
  load.start(owner, undefined).finish(false, error)
  expect(canAutomaticallyReadHostCatalog(client, 'paged-host')).toBe(automatic)
  if (automatic) {
    load.start(owner, undefined).finish(true, undefined)
  } else {
    expect(() => load.start(owner, undefined)).toThrow(error)
  }
})
