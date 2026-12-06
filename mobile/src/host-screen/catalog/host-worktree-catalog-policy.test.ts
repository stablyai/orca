import { expect, it, vi } from 'vitest'
import { WORKTREE_PS_PAGES_RUNTIME_CAPABILITY } from '../../../../src/shared/worktree/catalog/worktree-catalog-pages'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { hostObserverOptions } from '../../query/host-query'
import { createOrcaQueryClient } from '../../query/orca-query-client'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { markRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import {
  HOST_LIST_TARGET,
  hostedHostWorktreeCatalogQuery,
  nativeHostWorktreeCatalogQuery,
  NO_HOST_LIST_INPUT
} from './host-worktree-catalog-query'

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
