import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { RateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-types'

type TestEnvironment = {
  id: string
  createdAt: number
  pairingRevision?: number
}

const mocks = vi.hoisted(() => {
  const environment: { value: TestEnvironment } = {
    value: { id: 'first', createdAt: 1 }
  }
  return {
    callRuntimeResult: vi.fn(),
    getClientForEnvironment: vi.fn(),
    environment
  }
})

vi.mock('../../runtime/client/web-runtime-calls', () => ({
  callRuntimeResult: mocks.callRuntimeResult
}))

vi.mock('../../runtime/client/web-runtime-session', () => ({
  getClientForEnvironment: mocks.getClientForEnvironment,
  requireActiveEnvironmentOrNull: () => mocks.environment.value
}))

vi.mock('../../../runtime/rpc/calls/runtime-rpc-result', () => ({
  RuntimeRpcCallError: class RuntimeRpcCallError extends Error {
    code = ''
  }
}))

import { createRateLimitsApi, notifyRateLimitsEnvironmentChanged } from './web-rate-limits-api'

describe('web rate limits environment isolation', () => {
  beforeEach(() => {
    mocks.environment.value = { id: 'first', createdAt: 1 }
    mocks.callRuntimeResult.mockReset()
    mocks.getClientForEnvironment.mockReset()
  })

  it('does not reuse usage from a previous pairing after the active server changes', async () => {
    const firstState = createEmptyRateLimitState({ copilotAuthConfigured: true })
    mocks.callRuntimeResult.mockResolvedValueOnce({ rateLimits: firstState })
    const api = createRateLimitsApi()

    await expect(api.get()).resolves.toEqual(firstState)

    notifyRateLimitsEnvironmentChanged(null)
    mocks.environment.value = { id: 'second', createdAt: 2 }
    notifyRateLimitsEnvironmentChanged()
    mocks.callRuntimeResult.mockRejectedValueOnce(new Error('server unavailable'))

    await expect(api.get()).resolves.toEqual(createEmptyRateLimitState())
  })

  it('publishes an empty state when the active server changes', async () => {
    const updates: RateLimitState[] = []
    const unsubscribe = vi.fn()
    mocks.getClientForEnvironment.mockReturnValue({
      subscribe: vi.fn(() => ({ unsubscribe }))
    })
    const api = createRateLimitsApi()
    const removeListener = api.onUpdate((state: RateLimitState) => {
      updates.push(state)
    })
    const firstState = createEmptyRateLimitState({ copilotAuthConfigured: true })
    mocks.callRuntimeResult.mockResolvedValueOnce({ rateLimits: firstState })

    await expect(api.get()).resolves.toEqual(firstState)

    mocks.environment.value = { id: 'second', createdAt: 2 }
    mocks.callRuntimeResult.mockRejectedValueOnce(new Error('server unavailable'))

    await expect(api.get()).resolves.toEqual(createEmptyRateLimitState())
    expect(updates.at(-1)).toEqual(createEmptyRateLimitState())

    removeListener()
  })

  it('restarts under the new server when pairing changes during subscription startup', async () => {
    let resolveFirstSubscription: (subscription: { unsubscribe: () => void }) => void = () => {}
    const firstSubscription = new Promise<{ unsubscribe: () => void }>((resolve) => {
      resolveFirstSubscription = resolve
    })
    const firstUnsubscribe = vi.fn()
    const secondUnsubscribe = vi.fn()
    const subscribe = vi
      .fn()
      .mockReturnValueOnce(firstSubscription)
      .mockReturnValueOnce({ unsubscribe: secondUnsubscribe })
    mocks.getClientForEnvironment.mockReturnValue({ subscribe })
    const api = createRateLimitsApi()
    const removeListener = api.onUpdate(() => {})

    await Promise.resolve()
    notifyRateLimitsEnvironmentChanged(null)
    mocks.environment.value = { id: 'second', createdAt: 2 }
    notifyRateLimitsEnvironmentChanged()
    resolveFirstSubscription({ unsubscribe: firstUnsubscribe })
    await firstSubscription
    await Promise.resolve()
    await Promise.resolve()

    expect(subscribe).toHaveBeenCalledTimes(2)
    expect(firstUnsubscribe).toHaveBeenCalledOnce()
    expect(secondUnsubscribe).not.toHaveBeenCalled()

    removeListener()
  })
})
