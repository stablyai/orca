import { beforeEach, expect, it, vi } from 'vitest'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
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
  await api.refreshMuse({ allowProbe: false })
  await api.refreshMuse({ allowProbe: true })
  await api.refreshAntigravity()
  await api.fetchInactiveAntigravityAccounts()
  await api.fetchInactiveAntigravityAccounts(true)
  await api.refresh()

  expect(vi.mocked(callRuntimeResult).mock.calls).toEqual([
    ['accounts.list', { refreshUsage: true, refreshProvider: 'grok' }, 30_000],
    ['accounts.list', { refreshUsage: true, refreshProvider: 'cursor' }, 30_000],
    ['accounts.list', { refreshUsage: true, refreshProvider: 'opencode-go' }, 30_000],
    ['accounts.list', { refreshUsage: true, refreshProvider: 'zcode' }, 30_000],
    ['accounts.list', { refreshUsage: true, refreshProvider: 'muse' }, 120_000],
    [
      'accounts.list',
      { refreshUsage: true, refreshProvider: 'muse', allowMuseQuotaProbe: true },
      120_000
    ],
    ['accounts.list', { refreshUsage: true, refreshProvider: 'antigravity' }, 30_000],
    ['accounts.list', { refreshUsage: true }, 120_000]
  ])
})

it('rejects a failed manual Muse refresh', async () => {
  vi.mocked(callRuntimeResult).mockRejectedValueOnce(new Error('offline'))
  await expect(createRateLimitsApi().refreshMuse()).rejects.toThrow('offline')
})
