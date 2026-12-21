import { beforeEach, expect, it, vi } from 'vitest'
import { createStore, type StateCreator } from 'zustand'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { createRateLimitSlice, type RateLimitSlice } from '../../../store/slices/usage/rate-limits'
import { RuntimeRpcCallError } from '../../../runtime/rpc/calls/runtime-rpc-result'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { createRateLimitsApi } from './web-rate-limits-api'

vi.mock('../../runtime/client/web-runtime-calls', () => ({
  callRuntimeResult: vi.fn()
}))

beforeEach(() => {
  vi.mocked(callRuntimeResult)
    .mockReset()
    .mockResolvedValue({ rateLimits: createEmptyRateLimitState() })
})

it("never hands the server's own usage back as a WSL distro's (#42644)", async () => {
  const api = createRateLimitsApi()
  expect(
    await api.readUsageForRuntimeTarget({ runtime: 'wsl', wslDistro: 'Ubuntu' }, [
      'claude',
      'codex'
    ])
  ).toBeNull()
  expect(
    await api.readAntigravityUsageForTarget({ runtime: 'wsl', wslDistro: 'Ubuntu' })
  ).toBeNull()
})

it('routes single-provider explicit refreshes with refreshProvider instead of global refresh', async () => {
  const api = createRateLimitsApi()
  await api.refreshGrok()
  await api.refreshCursor()
  await api.refreshOpenCodeGo()
  await api.refreshZcode()
  await api.refreshAntigravity()
  await api.fetchInactiveAntigravityAccounts()
  await api.fetchInactiveAntigravityAccounts(true)
  await api.refresh()

  expect(vi.mocked(callRuntimeResult).mock.calls).toEqual([
    ['accounts.list', { refreshUsage: true, refreshProvider: 'grok' }, 30_000],
    ['accounts.list', { refreshUsage: true, refreshProvider: 'cursor' }, 30_000],
    ['accounts.list', { refreshUsage: true, refreshProvider: 'opencode-go' }, 30_000],
    ['accounts.list', { refreshUsage: true, refreshProvider: 'zcode' }, 30_000],
    ['accounts.list', { refreshUsage: true, refreshProvider: 'antigravity' }, 30_000],
    ['accounts.list', { refreshUsage: true }, 30_000]
  ])
})

it('shares one pendingClaudeRefresh for paired Claude actions separate from broad refresh and falls back on invalid_argument', async () => {
  const api = createRateLimitsApi()
  const claudeGate = Promise.withResolvers<{
    rateLimits: ReturnType<typeof createEmptyRateLimitState>
  }>()
  const broadGate = Promise.withResolvers<{
    rateLimits: ReturnType<typeof createEmptyRateLimitState>
  }>()
  vi.mocked(callRuntimeResult).mockImplementation((_method, params) => {
    const isClaude =
      typeof params === 'object' &&
      params !== null &&
      'refreshProvider' in params &&
      params.refreshProvider === 'claude'
    return isClaude ? claudeGate.promise : broadGate.promise
  })

  const active = api.refreshClaudeForTarget({ runtime: 'host', wslDistro: null })
  const inactive = api.fetchInactiveClaudeAccounts()
  const broad = api.refresh()

  expect(vi.mocked(callRuntimeResult).mock.calls).toEqual([
    [
      'accounts.list',
      { refreshUsage: true, refreshProvider: 'claude', displayedAccounts: ['claude'] },
      30_000
    ],
    ['accounts.list', { refreshUsage: true }, 30_000]
  ])

  claudeGate.resolve({ rateLimits: createEmptyRateLimitState() })
  broadGate.resolve({ rateLimits: createEmptyRateLimitState() })
  await Promise.all([active, inactive, broad])

  // Old hosts rejecting refreshProvider='claude' with invalid_argument fall back once.
  vi.mocked(callRuntimeResult)
    .mockReset()
    .mockRejectedValueOnce(
      new RuntimeRpcCallError({
        id: '1',
        ok: false,
        error: { code: 'invalid_argument', message: 'unknown provider' }
      })
    )
    .mockResolvedValueOnce({ rateLimits: createEmptyRateLimitState() })
  await api.fetchInactiveClaudeAccounts()
  expect(vi.mocked(callRuntimeResult).mock.calls).toEqual([
    [
      'accounts.list',
      { refreshUsage: true, refreshProvider: 'claude', displayedAccounts: ['claude'] },
      30_000
    ],
    ['accounts.list', { refreshUsage: true, displayedAccounts: ['claude'] }, 30_000]
  ])
})

it('sends one combined Claude RPC through the real store on web while keeping desktop sequential', async () => {
  const api = createRateLimitsApi()
  expect(api.claudeTargetRefreshIncludesInactive).toBe(true)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createRateLimitSlice reads and updates only its own RateLimitSlice fields.
  const store = createStore(createRateLimitSlice as unknown as StateCreator<RateLimitSlice>)
  try {
    vi.stubGlobal('window', { api: { rateLimits: api } })
    await store.getState().refreshProviderUsage('claude')
    expect(vi.mocked(callRuntimeResult).mock.calls).toEqual([
      [
        'accounts.list',
        { refreshUsage: true, refreshProvider: 'claude', displayedAccounts: ['claude'] },
        30_000
      ]
    ])
    await store.getState().refreshProviderUsage('claude')
    expect(vi.mocked(callRuntimeResult)).toHaveBeenCalledTimes(2)

    const order: string[] = []
    vi.stubGlobal('window', {
      api: {
        rateLimits: {
          refreshClaudeForTarget: async () => (order.push('active'), createEmptyRateLimitState()),
          fetchInactiveClaudeAccounts: async () => void order.push('inactive')
        }
      }
    })
    await store.getState().refreshProviderUsage('claude')
    expect(order).toEqual(['active', 'inactive'])
  } finally {
    vi.unstubAllGlobals()
  }
})
