import { expect, it } from 'vitest'
import { UsageLimitAccountFallback } from './usage-limit-account-fallback'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { hostTestRestingOptionsRecord } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

const NOW = 1_800_000_000_000
function reading(usedPercent: number): ProviderRateLimits {
  return {
    provider: 'codex',
    status: 'ok',
    updatedAt: NOW,
    error: null,
    weekly: null,
    session: { usedPercent, resetsAt: NOW + 3_600_000, windowMinutes: 300, resetDescription: null }
  }
}
function settings(): Partial<GlobalSettings> {
  return {
    activeCodexManagedAccountId: 'a',
    nativeChatUsageLimitAccountFallback: { codex: ['b', 'c'], claude: [], checkIntervalMinutes: 2 },
    codexManagedAccounts: ['a', 'b', 'c'].map((id) => ({
      id,
      email: `${id}@example.com`,
      managedHomePath: `/homes/${id}`,
      createdAt: 0,
      updatedAt: 0,
      lastAuthenticatedAt: 0
    }))
  }
}

it('selects the first opted-in account with fresh room and never overwrites a later manual selection', async () => {
  const snapshot = settings()
  let clock = NOW
  const fallback = new UsageLimitAccountFallback({
    settings: () => snapshot,
    now: () => clock,
    launchHome: async () => ({ variable: 'CODEX_HOME', path: '/homes/a' }),
    usage: () => ({
      readUsageLimitFallbackAccount: async (_provider, id) => ({
        ...reading(id === 'b' ? 100 : 20),
        updatedAt: clock
      })
    }),
    select: async (_provider, id) => {
      snapshot.activeCodexManagedAccountId = id
    }
  })
  const record = hostTestRestingOptionsRecord()
  const apply = await fallback.prepare(record)
  expect(apply).not.toBeNull()
  expect(snapshot.activeCodexManagedAccountId).toBe('a')
  snapshot.activeCodexManagedAccountId = 'b'
  expect(await apply!()).toBe(false)
  expect(snapshot.activeCodexManagedAccountId).toBe('b')
  snapshot.activeCodexManagedAccountId = 'a'
  expect(await fallback.prepare(record)).toBeNull()
  clock += 120_000
  const retry = await fallback.prepare(record)
  expect(await retry!()).toBe(true)
  expect(snapshot.activeCodexManagedAccountId).toBe('c')
})
