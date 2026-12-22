import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  parseAntigravityUsageEnvelope,
  projectAntigravityUsageLimits
} from '../providers/antigravity/antigravity-usage-response'
import { fetchActiveClaudeRateLimits } from '../providers/claude/claude-active-usage-fetch'
import { fetchInactiveClaudeAccountUsage } from '../providers/claude/claude-managed-account-usage'
import {
  fetchCodexRateLimits,
  consumeCodexRateLimitResetCredit
} from '../providers/codex/codex-fetcher'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import { selectedUsageIds } from './service-types'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import {
  latestAccountReading,
  usageRejectsLogin
} from '../../providers/accounts/next-account-resolution'
import { evaluatePayerDemand } from '../../../shared/agent-accounts/next-account-in-order'
import { RateLimitService } from './rate-limit-service'
import { storedAccount } from '../../providers/accounts/automatic-antigravity-account-switch.test-fixture'
import { createAgyCandidatePicker } from '../../providers/accounts/automatic-antigravity-quota-cuts'
import { withStoredAntigravityReading } from '../../antigravity/native-account-usage-schema'

vi.mock('../providers/claude/claude-active-usage-fetch', () => ({
  fetchActiveClaudeRateLimits: vi.fn()
}))
vi.mock('../providers/claude/claude-managed-account-usage', () => ({
  fetchInactiveClaudeAccountUsage: vi.fn()
}))
vi.mock('../providers/codex/codex-fetcher', () => ({
  fetchCodexRateLimits: vi.fn(),
  consumeCodexRateLimitResetCredit: vi.fn()
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

const host = { runtime: 'host', wslDistro: null } as const
const start = 1_800_000_000_000
const reset = start + 7_200_000
const slot = { accountId: 'backup', ...host }
const spent = { usedPercent: 100, resetsAt: reset, windowMinutes: 300, resetDescription: null }
const full: ProviderRateLimits = {
  provider: 'codex',
  status: 'ok',
  updatedAt: start,
  error: null,
  session: spent,
  weekly: null,
  usageMetadata: { readingAccount: slot }
}
const offline: ProviderRateLimits = {
  ...full,
  session: null,
  status: 'error',
  error: 'offline',
  updatedAt: start + 3600000,
  usageMetadata: { attemptedAccount: slot }
}
const claude: ProviderRateLimits = {
  ...full,
  provider: 'claude',
  session: null,
  fableWeekly: spent
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(start)
})
const serviceFor = () => {
  const service = new RateLimitService()
  service.setCodexHomePathResolver(() => ({
    kind: 'ready',
    codexHomePath: '/invented/home',
    readingAccount: slot
  }))
  return service
}
afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
})

it('keeps a spent model through selection and a skipped read until removal', async () => {
  const s = serviceFor()
  s.setInactiveClaudeAccountsResolver(() => [{ id: 'backup' }])
  vi.mocked(fetchInactiveClaudeAccountUsage).mockResolvedValueOnce(claude)
  await s.fetchInactiveClaudeAccountsOnOpen()
  s.setInactiveClaudeAccountsResolver((selected) => {
    selectedUsageIds({ host: 'backup', wsl: {} }, [{ id: 'backup' }], 'default', selected)
    return []
  })
  await s.refreshForClaudeAccountChange('first', host, { skipFetch: true })
  expect((await s.getState()).inactiveClaudeAccounts).toEqual([])
  expect(
    latestAccountReading(s.cachedAccountUsage('claude', true), 'backup')?.fableWeekly?.usedPercent
  ).toBe(100)
  s.setInactiveClaudeAccountsResolver(() => [])
  await s.getState()
  expect(s.cachedAccountUsage('claude', true).size).toBe(0)
})

it('replaces the entire System default reading when the new login has no Fable limit', async () => {
  const s = serviceFor()
  s.setInactiveClaudeAccountsResolver(() => [{ id: HOST_SYSTEM_DEFAULT_USAGE_IDS.claude }])
  const first = { ...claude, usageMetadata: { readingAccount: { ...host, accountId: null } } }
  vi.mocked(fetchInactiveClaudeAccountUsage)
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce({ ...first, fableWeekly: null, updatedAt: start + 120000 })
  await s.fetchInactiveClaudeAccountsOnOpen()
  vi.setSystemTime(start + 120000)
  await s.fetchInactiveClaudeAccountsOnOpen()
  expect(latestAccountReading(s.cachedAccountUsage('claude', true), null)?.fableWeekly).toBeNull()
})

it('uses only the affected model limit after a failed attempt and respects sign-out', () => {
  const read = (signedOutAt?: number) => {
    const failed = {
      ...offline,
      provider: 'claude' as const,
      usageMetadata: { attemptedAccount: slot, signedOutAt }
    }
    const obs = indexAccountUsageObservations<ProviderRateLimits>(failed, [
      { accountId: 'backup', rateLimits: claude }
    ])
    return latestAccountReading(obs, 'backup')
  }
  const status = (scope: 'ordinary' | 'fable', now: number) =>
    evaluatePayerDemand({ provider: 'claude', scope }, read(), now, { staleMs: 60000 }).status
  expect(status('fable', offline.updatedAt)).toBe('spent')
  expect(status('ordinary', offline.updatedAt)).toBe('unknown')
  expect(status('fable', reset)).toBe('unknown')
  expect(usageRejectsLogin(read(offline.updatedAt), { lastAuthenticatedAt: start })).toBe(true)
})

it('keeps a spent Codex window through a failed read until a new reading', async () => {
  const s = serviceFor()
  const room = { ...full, session: { ...spent, usedPercent: 20 }, updatedAt: offline.updatedAt + 1 }
  vi.mocked(fetchCodexRateLimits)
    .mockResolvedValueOnce(full)
    .mockResolvedValueOnce(offline)
    .mockResolvedValueOnce(room)
  await s.refreshCodexForTarget(host, true)
  const read = async (at: number) => {
    vi.setSystemTime(at)
    await s.refreshCodexForTarget(host, true)
    const reading = latestAccountReading(s.cachedAccountUsage('codex', true), 'backup')
    return evaluatePayerDemand({ provider: 'codex', scope: 'all' }, reading, at, { staleMs: 60000 })
      .status
  }
  expect(await read(offline.updatedAt)).toBe('spent')
  expect(await read(room.updatedAt)).toBe('room')
})

it('clears usage when Codex rejects a login', async () => {
  const s = serviceFor()
  vi.mocked(fetchCodexRateLimits)
    .mockResolvedValueOnce(full)
    .mockResolvedValueOnce({
      ...offline,
      updatedAt: start + 1,
      error: '401 Unauthorized',
      usageMetadata: { attemptedAccount: slot, failureKind: 'stale-token' }
    })
  await s.refreshCodexForTarget(host, true)
  await s.refreshCodexForTarget(host, true)
  expect((await s.getState()).codex?.session).toBeNull()
})

it.each(['reset', 'alreadyRedeemed'] as const)(
  'clears the Codex limit after %s even when every follow-up read fails',
  async (outcome) => {
    const s = serviceFor()
    vi.mocked(fetchCodexRateLimits).mockResolvedValueOnce(full).mockResolvedValue(offline)
    await s.refreshCodexForTarget(host, true)
    vi.mocked(consumeCodexRateLimitResetCredit).mockResolvedValue(outcome)
    const result = await s.consumeCodexRateLimitResetCredit({
      idempotencyKey: 'test',
      accountId: slot.accountId,
      target: host,
      codexHomePath: '/invented/home'
    })
    expect(result.state.codex?.session).toBeNull()
    expect(latestAccountReading(s.cachedAccountUsage('codex', true), 'backup')?.session).toBeNull()
  }
)

const agy = (updatedAt: number, id: string, usedPercent: number): ProviderRateLimits => ({
  ...full,
  provider: 'antigravity',
  session: null,
  usageMetadata: undefined,
  updatedAt,
  buckets: [{ ...spent, id, name: 'Weekly', usedPercent }]
})
const first = storedAccount('b', 'fixture', agy(start, 'gemini-weekly', 100))
it('accepts new usage after the system clock moves back', () => {
  vi.setSystemTime(start - 3600000)
  const fresh = agy(Date.now(), 'gemini-weekly', 5)
  const usage = withStoredAntigravityReading(first, host, fresh, 'active')
  expect(usage[0].rateLimits.buckets?.[0].usedPercent).toBe(5)
})

it('keeps a Gemini limit through a partial update for the other model group until reset', () => {
  const usage = withStoredAntigravityReading(first, host, agy(start + 1, '3p-weekly', 10), 'active')
  const backups = [{ account: { ...first, usage } }, { account: storedAccount('c', 'fixture') }]
  const picker = (at: number) =>
    createAgyCandidatePicker(backups, undefined, host, at, 60000, () => true)
  const pick = picker(start + 3600000)
  expect(pick('gemini')).toMatchObject({ candidate: { accountId: 'c' } })
  expect(pick('3p')).toMatchObject({ candidate: { accountId: 'b' } })
  expect(picker(reset)('gemini')).toMatchObject({ candidate: { accountId: 'b' } })
})

it('does not revive a spent preview after a newer live reading and a failed check', async () => {
  const s = serviceFor()
  s.setInactiveClaudeAccountsResolver(() => [{ id: 'backup' }])
  vi.mocked(fetchInactiveClaudeAccountUsage).mockResolvedValueOnce({
    ...full,
    provider: 'claude'
  })
  await s.fetchInactiveClaudeAccountsOnOpen()
  s.setInactiveClaudeAccountsResolver((selected) => {
    selected?.set('backup', [slot])
    return []
  })
  await s.refreshForClaudeAccountChange('first', host, { skipFetch: true })
  const read = () => latestAccountReading(s.cachedAccountUsage('claude', true), 'backup')
  expect(read()?.session?.usedPercent).toBe(100)
  vi.setSystemTime(start + 1000)
  s.setAccountUsageDeltasEnabled(() => true)
  s.setLiveUsageAccountResolver(() => ({
    account: slot,
    credentialRevision: 1,
    selectedOnHost: true
  }))
  const report = s.bindClaudeRateLimits('/fixture', 'backup')
  report?.({
    configDir: '/fixture',
    fiveHour: { used_percentage: 20, resets_at: reset / 1000 },
    sevenDay: null
  })
  expect(read()?.session?.usedPercent).toBe(20)
  vi.setSystemTime(offline.updatedAt)
  vi.mocked(fetchActiveClaudeRateLimits).mockResolvedValueOnce({ ...offline, provider: 'claude' })
  await s.refreshClaudeForTarget(host, true)
  expect(
    evaluatePayerDemand({ provider: 'claude', scope: 'ordinary' }, read(), Date.now(), {
      staleMs: 60000
    }).status
  ).toBe('unknown')
})

it('clears a spent Gemini group when agy explicitly disables its quota', () => {
  const weekly = {
    name: 'Weekly Limit Remaining',
    window: 'weekly',
    remaining_fraction: 0.8,
    reset_time: new Date(reset).toISOString()
  }
  const reading = parseAntigravityUsageEnvelope({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          { name: 'Gemini Models', buckets: [{ ...weekly, id: 'gemini-weekly', disabled: true }] },
          { name: 'Claude and GPT models', buckets: [{ ...weekly, id: '3p-weekly' }] }
        ]
      }
    }
  })
  const limits = projectAntigravityUsageLimits(reading!, start + 1)
  const usage = withStoredAntigravityReading(first, host, limits, 'active')
  expect(usage[0].rateLimits.buckets?.map((b) => b.id)).toEqual(['3p-weekly'])
})
