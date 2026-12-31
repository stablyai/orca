import { expect, it, vi } from 'vitest'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import { ResourceStatusParams } from '#shared/rpc-contract/accounts/accounts-params'
import type { RpcContext } from '../core'
import { RESOURCE_METHODS } from './resource'

it.each([false, true])('reads identity-free usage with refresh=%s', async (refresh) => {
  const snapshot = createEmptyRateLimitState()
  const limits = {
    getState: vi.fn().mockResolvedValue(snapshot),
    refreshIfStale: vi.fn().mockResolvedValue(snapshot)
  }
  const accounts = { requireUsageRateLimits: () => limits }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this handler only reads the usage service from host accounts.
  const ctx = { runtime: { parts: { host: { accounts } } } } as unknown as RpcContext
  const params = ResourceStatusParams.parse(refresh ? { refresh } : {})
  const result = await RESOURCE_METHODS[0]!.handler(params, ctx)
  expect(limits.getState).toHaveBeenCalledTimes(refresh ? 0 : 1)
  expect(limits.refreshIfStale).toHaveBeenCalledTimes(refresh ? 1 : 0)
  expect(result).toEqual({ queriedAt: expect.any(String), providers: {} })
})
