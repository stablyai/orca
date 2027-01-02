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

import {
  createRateLimitsApi,
  fetchAccountsSnapshot,
  notifyRateLimitsEnvironmentChanged
} from './web-rate-limits-api'

const claudeAccounts = {
  accounts: [],
  activeAccountId: null,
  activeAccountIdsByRuntime: { host: null, wsl: {} }
}
const codexAccounts = claudeAccounts

function stateWithoutCodebuddy(): Omit<RateLimitState, 'codebuddy'> {
  const { codebuddy: _omitted, ...rest } = createEmptyRateLimitState()
  return rest
}

describe('web accounts.list CodeBuddy compatibility', () => {
  beforeEach(() => {
    mocks.environment.value = { id: 'first', createdAt: 1 }
    mocks.callRuntimeResult.mockReset()
    mocks.getClientForEnvironment.mockReset()
  })

  it('keeps the roster usable when accounts.list carries no usage', async () => {
    mocks.callRuntimeResult.mockResolvedValueOnce({ claude: claudeAccounts, codex: codexAccounts })
    const roster = await fetchAccountsSnapshot(false)
    expect(roster.claude).toBe(claudeAccounts)
    expect(roster.codex).toBe(codexAccounts)
    expect(roster.rateLimits).toBeNull()

    mocks.callRuntimeResult.mockResolvedValueOnce({
      claude: claudeAccounts,
      codex: codexAccounts,
      rateLimits: null
    })
    await expect(fetchAccountsSnapshot(false)).resolves.toMatchObject({ rateLimits: null })
  })

  it('settles an omitted CodeBuddy slot and preserves a pending null', async () => {
    mocks.callRuntimeResult.mockResolvedValueOnce({
      claude: claudeAccounts,
      codex: codexAccounts,
      rateLimits: stateWithoutCodebuddy()
    })
    const api = createRateLimitsApi()
    await expect(api.get()).resolves.toMatchObject({
      codebuddy: {
        provider: 'codebuddy',
        session: null,
        weekly: null,
        updatedAt: 0,
        error: null,
        status: 'unavailable'
      }
    })

    const pending = { ...stateWithoutCodebuddy(), codebuddy: null }
    mocks.callRuntimeResult.mockResolvedValueOnce({
      claude: claudeAccounts,
      codex: codexAccounts,
      rateLimits: pending
    })
    await expect(api.get()).resolves.toMatchObject({ codebuddy: null })
  })

  it('normalizes the subscription snapshot the same way', async () => {
    const streamHandlers: { onResponse?: (response: unknown) => void } = {}
    mocks.getClientForEnvironment.mockReturnValue({
      subscribe: vi.fn((_method: string, _params: unknown, handlers) => {
        streamHandlers.onResponse = handlers.onResponse
        return { unsubscribe: vi.fn() }
      })
    })
    const updates: RateLimitState[] = []
    const api = createRateLimitsApi()
    const removeListener = api.onUpdate((state) => updates.push(state))
    // Settle the subscription chain so the stream is live before snapshot messages arrive.
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    streamHandlers.onResponse?.({
      ok: true,
      result: { snapshot: { rateLimits: stateWithoutCodebuddy() } }
    })
    expect(updates.at(-1)?.codebuddy).toEqual({
      provider: 'codebuddy',
      session: null,
      weekly: null,
      updatedAt: 0,
      error: null,
      status: 'unavailable'
    })

    streamHandlers.onResponse?.({
      ok: true,
      result: { snapshot: { rateLimits: { ...stateWithoutCodebuddy(), codebuddy: null } } }
    })
    expect(updates.at(-1)?.codebuddy).toBeNull()

    removeListener()
  })

  it('retries a displayed CodeBuddy through refreshProvider instead of the shared list', async () => {
    const sharedState = createEmptyRateLimitState({ copilotAuthConfigured: true })
    const codebuddyState = createEmptyRateLimitState()
    // The shared lane settles first; the refresh must resolve with CodeBuddy's newer publication.
    mocks.callRuntimeResult.mockImplementation(
      (_method: string, params: { refreshProvider?: string }) =>
        params.refreshProvider === 'codebuddy'
          ? Promise.resolve().then(() => ({
              claude: claudeAccounts,
              codex: codexAccounts,
              rateLimits: codebuddyState
            }))
          : { claude: claudeAccounts, codex: codexAccounts, rateLimits: sharedState }
    )
    const api = createRateLimitsApi()

    await expect(api.refresh(['claude', 'codex', 'codebuddy'])).resolves.toEqual(codebuddyState)
    expect(mocks.callRuntimeResult).toHaveBeenCalledTimes(2)
    expect(mocks.callRuntimeResult).toHaveBeenCalledWith(
      'accounts.list',
      { refreshUsage: true, displayedAccounts: ['claude', 'codex'] },
      30_000
    )
    expect(mocks.callRuntimeResult).toHaveBeenCalledWith(
      'accounts.list',
      { refreshUsage: true, refreshProvider: 'codebuddy' },
      30_000
    )
  })

  it('refreshes a CodeBuddy-only display without a shared accounts list', async () => {
    const codebuddyState = createEmptyRateLimitState({ copilotAuthConfigured: true })
    mocks.callRuntimeResult.mockResolvedValueOnce({
      claude: claudeAccounts,
      codex: codexAccounts,
      rateLimits: codebuddyState
    })
    const api = createRateLimitsApi()

    await expect(api.refresh(['codebuddy'])).resolves.toEqual(codebuddyState)
    expect(mocks.callRuntimeResult).toHaveBeenCalledTimes(1)
    expect(mocks.callRuntimeResult).toHaveBeenCalledWith(
      'accounts.list',
      { refreshUsage: true, refreshProvider: 'codebuddy' },
      30_000
    )
  })
})

describe('web rate limits environment isolation', () => {
  beforeEach(() => {
    mocks.environment.value = { id: 'first', createdAt: 1 }
    mocks.callRuntimeResult.mockReset()
    mocks.getClientForEnvironment.mockReset()
  })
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
