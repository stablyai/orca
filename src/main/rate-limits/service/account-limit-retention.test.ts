import { afterEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { fetchInactiveClaudeAccountUsage } from '../providers/claude/claude-managed-account-usage'
import { fetchCodexRateLimits } from '../providers/codex/codex-fetcher'
import { selectedUsageIds } from './service-types'
import { latestAccountReading } from '../../providers/accounts/next-account-resolution'
import { evaluatePayerDemand } from '../../../shared/agent-accounts/next-account-in-order'
import { RateLimitService } from './rate-limit-service'
import { createAgyCandidatePicker } from '../../providers/accounts/automatic-antigravity-quota-cuts'
import { withStoredAntigravityReading } from '../../antigravity/native-account-usage-schema'

vi.mock('../providers/claude/claude-managed-account-usage', () => ({
  fetchInactiveClaudeAccountUsage: vi.fn()
}))
vi.mock('../providers/codex/codex-fetcher', () => ({ fetchCodexRateLimits: vi.fn() }))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))
const HOST = { runtime: 'host', wslDistro: null } as const
const start = 1800000000000
function useClock() {
  vi.useFakeTimers()
  vi.setSystemTime(start)
}
afterEach(() => {
  vi.useRealTimers()
})

it('keeps a spent model through selection and a skipped read', async () => {
  useClock()
  const service = new RateLimitService()
  const slot = { accountId: 'backup', ...HOST }
  const spent: ProviderRateLimits = {
    provider: 'claude',
    session: null,
    weekly: null,
    fableWeekly: {
      usedPercent: 100,
      resetsAt: start + 60000,
      windowMinutes: 300,
      resetDescription: null
    },
    updatedAt: start,
    status: 'ok',
    error: null,
    usageMetadata: { readingAccount: slot }
  }
  service.setInactiveClaudeAccountsResolver(() => [{ id: 'backup' }])
  vi.mocked(fetchInactiveClaudeAccountUsage).mockResolvedValueOnce(spent)
  await service.fetchInactiveClaudeAccountsOnOpen()
  expect(
    (await service.getState()).inactiveClaudeAccounts[0]?.rateLimits?.fableWeekly?.usedPercent
  ).toBe(100)
  service.setInactiveClaudeAccountsResolver((selected) => {
    selectedUsageIds({ host: 'backup', wsl: {} }, [{ id: 'backup' }], 'default', selected)
    return []
  })
  await service.refreshForClaudeAccountChange('first', HOST, { skipFetch: true })
  expect((await service.getState()).inactiveClaudeAccounts).toEqual([])
  expect(
    [...service.cachedAccountUsage('claude', true).values()][0]?.fableWeekly?.usedPercent
  ).toBe(100)
  service.setInactiveClaudeAccountsResolver(() => [])
  await service.getState()
  expect(service.cachedAccountUsage('claude', true).size).toBe(0)
})

it('keeps only unreset Codex limits through offline previews and drops them on a new reading', async () => {
  useClock()
  const service = new RateLimitService()
  const slot = { accountId: 'backup', ...HOST }
  service.setInactiveCodexAccountsResolver(() => [
    {
      id: 'backup',
      readingAccount: slot,
      resolveHome: () => ({
        kind: 'ready',
        managedHomePath: '/accounts/backup',
        backendUsageOnly: true
      })
    }
  ])
  const later = start + 3600000
  const session = {
    usedPercent: 100,
    resetsAt: later + 60000,
    windowMinutes: 300,
    resetDescription: null
  }
  const full: ProviderRateLimits = {
    weekly: null,
    status: 'ok',
    error: null,
    updatedAt: start,
    provider: 'codex',
    session,
    usageMetadata: { readingAccount: slot }
  }
  vi.mocked(fetchCodexRateLimits)
    .mockResolvedValueOnce(full)
    .mockResolvedValueOnce({
      ...full,
      session: null,
      status: 'error',
      error: 'offline',
      updatedAt: later,
      usageMetadata: { attemptedAccount: slot }
    })
    .mockResolvedValueOnce({
      ...full,
      session: { ...session, usedPercent: 20 },
      updatedAt: later + 1
    })
  await service.fetchInactiveCodexAccountsOnOpen(true)
  vi.setSystemTime(later)
  await service.fetchInactiveCodexAccountsOnOpen(true)
  const status = () =>
    evaluatePayerDemand(
      { provider: 'codex', scope: 'all' },
      latestAccountReading(service.cachedAccountUsage('codex', true), 'backup'),
      Date.now(),
      { auth: { lastAuthenticatedAt: start }, staleMs: 60000 }
    ).status
  expect(status()).toBe('spent')
  vi.setSystemTime(later + 1)
  await service.fetchInactiveCodexAccountsOnOpen(true)
  expect(status()).toBe('room')
})

it('keeps a Gemini limit through a partial update for the other model group until reset', () => {
  const reset = start + 60000
  const bucket = {
    id: 'gemini-weekly',
    name: 'Weekly',
    usedPercent: 100,
    windowMinutes: 10080,
    resetsAt: reset,
    resetDescription: null
  }
  const reading: ProviderRateLimits = {
    provider: 'antigravity',
    session: null,
    weekly: null,
    status: 'ok',
    error: null,
    updatedAt: start - 86400000,
    buckets: [bucket]
  }
  const account = (id: string) => ({
    id,
    credentials: 'fixture',
    authMethod: 'consumer',
    email: `${id}@example.invalid`,
    createdAt: 0,
    updatedAt: 0,
    subject: id
  })
  const first = {
    ...account('b'),
    usage: [{ target: HOST, rateLimits: reading, source: 'active' as const }]
  }
  const usage = withStoredAntigravityReading(
    first,
    HOST,
    {
      ...reading,
      updatedAt: start - 7200000,
      buckets: [{ ...bucket, id: '3p-weekly', usedPercent: 10 }]
    },
    'active'
  )
  const backups = [{ account: { ...first, usage } }, { account: account('c') }]
  const picker = (at: number) =>
    createAgyCandidatePicker(backups, undefined, HOST, at, 60000, () => true)
  const pick = picker(start)
  expect(pick('gemini')).toMatchObject({ candidate: { accountId: 'c' } })
  expect(pick('3p')).toMatchObject({ candidate: { accountId: 'b' } })
  expect(picker(reset)('gemini')).toMatchObject({ candidate: { accountId: 'b' } })
})
