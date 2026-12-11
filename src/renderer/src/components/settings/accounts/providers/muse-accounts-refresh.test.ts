import { expect, it, vi } from 'vitest'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { createEmptyRateLimitState } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { executeMuseRefresh } from './muse-accounts-refresh'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))

it('applies the passive remote refresh result without starting a subscription', async () => {
  const rateLimits = createEmptyRateLimitState()
  vi.mocked(callRuntimeRpc).mockResolvedValue({ rateLimits })
  let received: typeof rateLimits | null = null
  await executeMuseRefresh({
    scopeEnvironmentId: 'remote',
    allowProbe: false,
    refreshMuseRateLimits: async () => {
      throw new Error('Unexpected local refresh')
    },
    onRemoteRefreshed: (next) => {
      received = next
    },
    onError: (error) => {
      throw error
    },
    onDone: () => {}
  })
  expect(received).toBe(rateLimits)
  expect(vi.mocked(callRuntimeRpc)).toHaveBeenCalledOnce()
  expect(vi.mocked(callRuntimeRpc)).toHaveBeenCalledWith(
    { kind: 'environment', environmentId: 'remote' },
    'accounts.list',
    { refreshUsage: true, refreshProvider: 'muse' },
    { timeoutMs: 120_000 }
  )
})
