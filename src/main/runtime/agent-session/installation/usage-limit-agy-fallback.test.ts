import { afterEach, expect, it } from 'vitest'
import { createAgyFallbackSource } from './usage-limit-agy-fallback'
import { UsageLimitAccountFallback } from './usage-limit-account-fallback'
import { harness, credential } from '../../../antigravity/native-account-test-fixtures'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import { withStoredAntigravityReading } from '../../../antigravity/native-account-usage-schema'
import { hostTestRestingOptionsRecord } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

afterEach(() => AGY_HOST_SELECTION.note({ accounts: [], selectedAccountId: null }))

it('rotates saved agy accounts with recent quota, rejects a stale manual switch, and never reuses pre-limit quota', async () => {
  const h = harness()
  const a = (await h.service.addCurrentAccount()).accounts[0].id
  h.setNative(credential('b'))
  const b = (await h.service.addCurrentAccount()).accounts.find((account) => account.id !== a)!.id
  await h.service.selectAccount(a)
  let clock = 1_800_000_000_000
  const vault = h.getVault()
  for (const account of vault.accounts) {
    account.usage = withStoredAntigravityReading(
      account,
      { runtime: 'host', wslDistro: null },
      {
        provider: 'antigravity',
        status: 'ok',
        updatedAt: clock - 1000,
        error: null,
        weekly: null,
        usageMetadata: { account: { id: account.id, email: account.email } },
        session: {
          usedPercent: 10,
          windowMinutes: 300,
          resetsAt: clock + 3_600_000,
          resetDescription: null
        }
      }
    )
  }
  await h.store.write(vault)
  AGY_HOST_SELECTION.note(vault)
  const settings: Pick<
    GlobalSettings,
    | 'antigravityChatAuth'
    | 'nativeChatUsageLimitAccountFallback'
    | 'nativeChatAutoContinueAfterUsageLimit'
  > = {
    nativeChatAutoContinueAfterUsageLimit: true,
    antigravityChatAuth: { method: 'oauth-personal' },
    nativeChatUsageLimitAccountFallback: {
      codex: [],
      claude: [],
      antigravity: [a, b],
      checkIntervalMinutes: 1
    }
  }
  const source = createAgyFallbackSource({
    service: async () => h.service,
    settings: () => settings,
    now: () => clock,
    rateLimits: () => null,
    launchUsesSavedAccounts: async () => true
  })
  const fallback = new UsageLimitAccountFallback({
    launchEnvironment: async () => ({}),
    settings: () => settings,
    now: () => clock,
    usage: () => null,
    additionalSource: source.prepare,
    launchHome: async () => null,
    select: async () => {
      throw new Error('Wrong provider selection path')
    }
  })
  const record = {
    ...hostTestRestingOptionsRecord(),
    provider: 'antigravity' as const,
    launchedAccount: {
      fence: 1,
      accountHome: hostTestRestingOptionsRecord().accountHome,
      accountId: a
    }
  }
  settings.antigravityChatAuth = { method: 'gemini-api-key' }
  expect(await source.prepare(record)).toBeNull()
  settings.antigravityChatAuth = { method: 'oauth-personal' }
  source.noteHit(record, { turnEndedAt: clock, fence: 1 })
  const apply = await fallback.prepare(record, clock)
  expect(apply).not.toBeNull()
  await h.service.selectAccount(b)
  await expect(apply!()).rejects.toThrow('superseded')
  await h.service.selectAccount(a)
  clock += 60_000
  const staleQuotaApply = await fallback.prepare(record, clock)
  const changedQuota = h.getVault()
  const candidate = changedQuota.accounts.find((account) => account.id === b)!
  const oldUsage = candidate.usage![0].rateLimits
  candidate.usage = withStoredAntigravityReading(
    candidate,
    { runtime: 'host', wslDistro: null },
    {
      ...oldUsage,
      updatedAt: clock,
      session: { ...oldUsage.session!, usedPercent: 100 }
    }
  )
  await h.store.write(changedQuota)
  await expect(staleQuotaApply!()).rejects.toThrow('superseded')
  expect((await h.service.readSelection()).selectedAccountId).toBe(a)
  candidate.usage = withStoredAntigravityReading(
    candidate,
    { runtime: 'host', wslDistro: null },
    {
      ...oldUsage,
      updatedAt: clock
    }
  )
  await h.store.write(changedQuota)
  clock += 60_000
  const retry = await fallback.prepare(record, clock)
  expect(await retry!()).toBe(true)
  expect((await h.service.readSelection()).selectedAccountId).toBe(b)
  AGY_HOST_SELECTION.note(h.getVault())
  const hitOnB = { ...record, launchedAccount: { ...record.launchedAccount, accountId: b } }
  source.noteHit(hitOnB, { turnEndedAt: clock, fence: 1 })
  expect(await fallback.prepare(hitOnB, clock)).toBeNull()
  expect((await h.service.readSelection()).selectedAccountId).toBe(b)
  await h.service.selectAccount(a)
  AGY_HOST_SELECTION.note(h.getVault())
  clock += 60_000
  source.noteHit(record, { turnEndedAt: clock, fence: 1 })
  expect(await fallback.prepare(record, clock)).toBeNull()
  expect((await h.service.readSelection()).selectedAccountId).toBe(a)
  clock += 300_001
  expect(await fallback.prepare(hitOnB, clock)).toBeNull()
  AGY_HOST_SELECTION.note({ accounts: [], selectedAccountId: null })
})
