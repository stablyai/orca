import { beforeEach, expect, it, vi } from 'vitest'
import { createStore, type StateCreator } from 'zustand'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { createRateLimitSlice, type RateLimitSlice } from '../../../store/slices/usage/rate-limits'
import { RuntimeRpcCallError } from '../../../runtime/rpc/calls/runtime-rpc-result'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { createRateLimitsApi } from './web-rate-limits-api'

const sessionState = vi.hoisted((): { env: { id: string } | null } => ({ env: { id: 'env-1' } }))
vi.mock('../../runtime/client/web-runtime-calls', () => ({ callRuntimeResult: vi.fn() }))
vi.mock('../../runtime/client/web-runtime-session', () => ({
  getClientForEnvironment: vi.fn(),
  requireActiveEnvironmentOrNull: () => sessionState.env
}))

beforeEach(() => {
  sessionState.env = { id: 'env-1' }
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

const CLAUDE_RPC = [
  'accounts.list',
  { refreshUsage: true, refreshProvider: 'claude', displayedAccounts: ['claude'] },
  30_000
] as const

it('shares pendingClaudeRefresh per environment separately from broad refresh, falls back on invalid_argument, and sends one web RPC through the store while keeping desktop sequential', async () => {
  const [api, mock] = [createRateLimitsApi(), vi.mocked(callRuntimeResult)]
  const host = { runtime: 'host' as const, wslDistro: null }
  const empty = () => ({ rateLimits: createEmptyRateLimitState() })
  const mk = () => Promise.withResolvers<ReturnType<typeof empty>>()
  expect(api.claudeTargetRefreshIncludesInactive).toBe(true)
  const [g1, broad, dying, fresh] = [mk(), mk(), mk(), mk()]
  mock.mockImplementation((_m, p) =>
    p && typeof p === 'object' && 'refreshProvider' in p ? g1.promise : broad.promise
  )
  const pending = Promise.all([
    api.refreshClaudeForTarget(host),
    api.fetchInactiveClaudeAccounts(),
    api.refresh()
  ])
  expect(mock.mock.calls).toEqual([CLAUDE_RPC, ['accounts.list', { refreshUsage: true }, 30_000]])
  await (g1.resolve(empty()), broad.resolve(empty()), pending)

  mock.mockReset().mockReturnValueOnce(dying.promise).mockReturnValueOnce(fresh.promise)
  const oldP = api.refreshClaudeForTarget(host)
  sessionState.env = { id: 'env-2' }
  const newP1 = api.refreshClaudeForTarget(host)
  expect(mock).toHaveBeenCalledTimes(2)
  await (dying.reject(new Error('old server disconnected')), oldP)
  const newP2 = api.fetchInactiveClaudeAccounts()
  expect(mock).toHaveBeenCalledTimes(2)
  await (fresh.resolve(empty()), Promise.all([newP1, newP2]))

  const err = new RuntimeRpcCallError({
    id: '1',
    ok: false,
    error: { code: 'invalid_argument', message: 'unknown' }
  })
  mock.mockReset().mockRejectedValueOnce(err).mockResolvedValue(empty())
  await api.fetchInactiveClaudeAccounts()
  expect(mock.mock.calls).toEqual([
    CLAUDE_RPC,
    ['accounts.list', { refreshUsage: true, displayedAccounts: ['claude'] }, 30_000]
  ])

  mock.mockClear()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createRateLimitSlice reads and updates only its own RateLimitSlice fields.
  const store = createStore(createRateLimitSlice as unknown as StateCreator<RateLimitSlice>)
  try {
    vi.stubGlobal('window', { api: { rateLimits: api } })
    await store.getState().refreshProviderUsage('claude')
    expect(mock.mock.calls).toEqual([CLAUDE_RPC])
    await store.getState().refreshProviderUsage('claude')
    expect(mock).toHaveBeenCalledTimes(2)
    const order: string[] = []
    const desktop = {
      refreshClaudeForTarget: async () => (order.push('active'), createEmptyRateLimitState()),
      fetchInactiveClaudeAccounts: async () => void order.push('inactive')
    }
    vi.stubGlobal('window', { api: { rateLimits: desktop } })
    await store.getState().refreshProviderUsage('claude')
    expect(order).toEqual(['active', 'inactive'])
  } finally {
    vi.unstubAllGlobals()
  }
})
