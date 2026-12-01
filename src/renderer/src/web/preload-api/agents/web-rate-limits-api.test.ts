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
  const read = await createRateLimitsApi().readUsageForRuntimeTarget(
    { runtime: 'wsl', wslDistro: 'Ubuntu' },
    ['claude', 'codex']
  )
  expect(read).toBeNull()
})

it('routes single-provider explicit refreshes with refreshProvider instead of global refresh', async () => {
  const api = createRateLimitsApi()
  await api.refreshGrok()
  await api.refreshCursor()
  await api.refreshOpenCodeGo()
  await api.refreshZcode()
  await api.refreshAntigravity()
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
