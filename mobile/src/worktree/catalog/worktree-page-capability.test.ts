import { expect, it, vi } from 'vitest'
import { WORKTREE_PS_PAGES_RUNTIME_CAPABILITY } from '../../../../src/shared/worktree/catalog/worktree-catalog-pages'
import { RUNTIME_RPC_REPLY_STAGED_CODE } from '../../../../src/shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { readHostedWorktreeCatalogSnapshot } from './worktree-catalog-page-read'
import { readWorktreePageCapability } from './worktree-page-capability'

const ready = { capabilities: [WORKTREE_PS_PAGES_RUNTIME_CAPABILITY] }
const legacy = { capabilities: [] }
const unpaged = { snapshotId: 'legacy', worktrees: [] }

it.each([
  ['unpaged success', 'invalid_response'],
  ['staged refusal', 'page_reply_over_budget']
] as const)(
  'fails a fresh %s without waiting for a status probe, then heals',
  async (anomaly, code) => {
    vi.useFakeTimers()
    let capability = ready
    const sent: { method: string; params: unknown }[] = []
    let nextRetry = false
    const rpc: RpcClient = {
      ...createFakeRpcClient(),
      sendRequest: async (method, params) => {
        sent.push({ method, params })
        if (method === 'status.get') {
          // A second status request would be held until its deadline if the first tap still probed.
          if (!nextRetry && sent.filter((call) => call.method === method).length > 1) {
            return new Promise<RpcResponse>(() => {})
          }
          return rpcSuccess('status', capability)
        }
        if (nextRetry || anomaly === 'unpaged success') {
          return rpcSuccess('catalog', unpaged)
        }
        return {
          id: 'catalog',
          ok: false,
          error: { code: RUNTIME_RPC_REPLY_STAGED_CODE, message: 'seeded staging' }
        }
      }
    }
    const abort = new AbortController()
    try {
      const first = readHostedWorktreeCatalogSnapshot(rpc, undefined, abort.signal, {
        freshRetry: true
      })
      const outcome = first.catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(0)
      expect(sent).toEqual([
        { method: 'status.get', params: undefined },
        {
          method: 'worktree.ps',
          params: expect.objectContaining({ page: expect.any(Object), afterSnapshotId: null })
        }
      ])
      await expect(outcome).resolves.toMatchObject({ code })

      nextRetry = true
      capability = legacy
      await expect(
        readHostedWorktreeCatalogSnapshot(rpc, undefined, undefined, { freshRetry: true })
      ).resolves.toMatchObject({ snapshotId: 'legacy', worktrees: [] })
      expect(sent.slice(2)).toEqual([
        { method: 'status.get', params: undefined },
        {
          method: 'worktree.ps',
          params: { limit: 10_000, afterSnapshotId: null, acceptRowDelta: true }
        }
      ])
    } finally {
      abort.abort()
      vi.useRealTimers()
    }
  }
)

it.each([false, true])(
  'an anomaly on an old decision leaves a newer status result (new epoch: %s)',
  async (newEpoch) => {
    let generation = 1
    const read = vi
      .fn<RpcClient['sendRequest']>()
      .mockResolvedValueOnce(rpcSuccess('status', ready))
      .mockResolvedValueOnce(rpcSuccess('status', legacy))
    const client = {
      ...createFakeRpcClient({ getGeneration: () => generation }),
      sendRequest: read
    }
    const signal = new AbortController().signal
    const old = await readWorktreePageCapability(client, signal)
    expect(old.kind).toBe('present')
    if (newEpoch) {
      generation += 1
    }
    const current = await readWorktreePageCapability(client, signal, Infinity)
    expect(current.kind).toBe('absent')
    if (old.kind === 'present') {
      old.invalidate()
    }
    await expect(readWorktreePageCapability(client, signal)).resolves.toBe(current)
    expect(read).toHaveBeenCalledTimes(2)
  }
)

it('ordinary read still re-probes and switches to a legacy query after an unpaged anomaly', async () => {
  const read = vi
    .fn<RpcClient['sendRequest']>()
    .mockResolvedValueOnce(rpcSuccess('status', ready))
    .mockResolvedValueOnce(rpcSuccess('catalog', unpaged))
    .mockResolvedValueOnce(rpcSuccess('status', legacy))
    .mockResolvedValueOnce(rpcSuccess('catalog', unpaged))
  const client = { ...createFakeRpcClient(), sendRequest: read }
  await expect(readHostedWorktreeCatalogSnapshot(client, undefined)).resolves.toMatchObject({
    snapshotId: 'legacy',
    listing: { mode: 'legacy' }
  })
  expect(read.mock.calls.map(([method]) => method)).toEqual([
    'status.get',
    'worktree.ps',
    'status.get',
    'worktree.ps'
  ])
})
