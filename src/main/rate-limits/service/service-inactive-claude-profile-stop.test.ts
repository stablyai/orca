import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeManagedAccountUsageOptions } from '../providers/claude/claude-usage-fetch-options'
import {
  createInactiveClaudeCoord,
  runInactiveClaudeAccountsPass,
  type InactiveClaudeFetchHost
} from './service-inactive-claude-fetch'

const reads = vi.hoisted(() => ({
  byId: new Map<string, (options: ClaudeManagedAccountUsageOptions) => ProviderRateLimits>()
}))
vi.mock('../providers/claude/claude-managed-account-usage', () => ({
  fetchInactiveClaudeAccountUsage: async (
    account: { id: string },
    options: ClaudeManagedAccountUsageOptions
  ) => reads.byId.get(account.id)!(options)
}))

const NOW = 1_700_000_000_000

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
})
afterEach(() => {
  vi.useRealTimers()
})

const reading = (usedPercent: number): ProviderRateLimits => ({
  provider: 'claude',
  status: 'ok',
  session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
  weekly: null,
  updatedAt: NOW,
  error: null
})

function makeHost(): InactiveClaudeFetchHost {
  return {
    coord: createInactiveClaudeCoord(),
    isEnabled: () => true,
    isStopped: () => false,
    getLastFetchAt: () => 0,
    setLastFetchAt: () => {},
    resolveAccounts: () => [{ id: 'a' }, { id: 'b' }],
    isRetryAfterActive: () => false,
    getGeneration: () => 1,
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
    mergeFetch: (fresh) => fresh,
    recordReading: () => {},
    pushToRenderer: () => {}
  }
}

it("keeps the next account's reading when an earlier account's profile lookup sees a denial", async () => {
  const host = makeHost()
  // The active fetch hands the profile lookup only this check, never the send check.
  let profileCheck: (() => boolean) | undefined
  reads.byId.set('a', (options) => {
    profileCheck = options.shouldSkipBackgroundSend
    options.onAdmissionOutcome?.('network-dispatched')
    return reading(10)
  })
  reads.byId.set('b', (options) => {
    // A denial lands while b is reading; a's background lookup then asks whether to stop.
    host.coord.sweepRetryAtMs = NOW + 60_000
    expect(profileCheck?.()).toBe(true)
    options.onAdmissionOutcome?.('network-dispatched')
    return reading(20)
  })
  const result = await runInactiveClaudeAccountsPass(host, false, false)
  expect(host.cache.get('a')?.session?.usedPercent).toBe(10)
  expect(host.cache.get('b')?.session?.usedPercent).toBe(20)
  expect(result.stoppedByDenial).toBe(true)
})

it('still stops the profile lookup once the pass is cancelled', async () => {
  const host = makeHost()
  let profileCheck: (() => boolean) | undefined
  let stopped = false
  host.isStopped = () => stopped
  reads.byId.set('a', (options) => {
    profileCheck = options.shouldSkipBackgroundSend
    options.onAdmissionOutcome?.('network-dispatched')
    return reading(10)
  })
  reads.byId.set('b', (options) => {
    options.onAdmissionOutcome?.('network-dispatched')
    return reading(20)
  })
  await runInactiveClaudeAccountsPass(host, false, false)
  expect(profileCheck?.()).toBe(false)
  stopped = true
  expect(profileCheck?.()).toBe(true)
})
