import { afterEach, expect, it, vi } from 'vitest'
import { fetchInactiveClaudeAccountUsage } from '../providers/claude/claude-managed-account-usage'
import { makeClaudeUsageResult } from '../providers/claude/claude-usage-result'
import { isRetryAfterActive } from './failure-backoff'
import { createInactiveClaudeCoord } from './service-inactive-claude-coordination'
import {
  runInactiveClaudeAccountsPass,
  type InactiveClaudeFetchHost
} from './service-inactive-claude-fetch'
import { applyStalePolicy } from './service-result-policy'

vi.mock('../providers/claude/claude-managed-account-usage', () => ({
  fetchInactiveClaudeAccountUsage: vi.fn()
}))

afterEach(() => {
  vi.useRealTimers()
})

it('resumes past each refused account when the shared and individual waits expire together', async () => {
  const start = Date.parse('2026-12-28T12:00:00Z')
  vi.useFakeTimers({ now: start })
  vi.mocked(fetchInactiveClaudeAccountUsage).mockImplementation(async ({ id }, options) => {
    if (id === 'c') {
      options?.onAdmissionOutcome?.('network-dispatched')
      return {
        ...makeClaudeUsageResult('ok', null, {}),
        session: { usedPercent: 42, windowMinutes: 300, resetsAt: null, resetDescription: null }
      }
    }
    const retryAtMs = Date.now() + 300_000
    options?.onAdmissionOutcome?.(id === 'a' ? 'fresh-http-denial' : 'cached-429-hold', retryAtMs)
    return makeClaudeUsageResult('error', '429', { failureKind: 'rate-limited', retryAtMs })
  })

  let lastFetchAt = 0
  const host: InactiveClaudeFetchHost = {
    coord: createInactiveClaudeCoord(),
    isEnabled: () => true,
    isStopped: () => false,
    getLastFetchAt: () => lastFetchAt,
    setLastFetchAt: (at) => {
      lastFetchAt = at
    },
    resolveAccounts: () => [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    isRetryAfterActive,
    getGeneration: () => 0,
    beginCycle: () => {
      const controller = new AbortController()
      return { controller, signal: controller.signal }
    },
    finishCycle: () => {},
    readsByHome: () => new Map(),
    allowUsagePanelSupplement: () => false,
    networkProxySettings: () => undefined,
    cache: new Map(),
    fetching: new Set(),
    mergeFetch: applyStalePolicy,
    recordReading: () => {},
    pushToRenderer: () => {}
  }
  const refresh = () => runInactiveClaudeAccountsPass(host, false, false)
  await refresh()
  expect([...host.cache.keys()]).toEqual(['a'])
  vi.setSystemTime(start + 120_000)
  await refresh()
  expect([...host.cache.keys()]).toEqual(['a'])
  vi.setSystemTime(start + 300_000)
  await refresh()
  expect([...host.cache.keys()]).toEqual(['a', 'b'])
  vi.setSystemTime(start + 600_000)
  await refresh()
  expect(host.cache.get('c')?.session?.usedPercent).toBe(42)
  expect(host.cache.get('a')?.usageMetadata?.retryAtMs).toBe(start + 900_000)
})
