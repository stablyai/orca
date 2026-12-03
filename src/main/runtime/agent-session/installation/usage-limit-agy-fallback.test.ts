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
  let clock = Date.now()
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
    'antigravityChatAuth' | 'nativeChatUsageLimitAccountFallback'
  > = {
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
    settings: () => settings,
    now: () => clock,
    usage: () => null,
    additionalSource: source,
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
  expect(await source(record, clock)).toBeNull()
  settings.antigravityChatAuth = { method: 'oauth-personal' }
  const apply = await fallback.prepare(record, clock)
  expect(apply).not.toBeNull()
  await h.service.selectAccount(b)
  await expect(apply!()).rejects.toThrow('superseded')
  await h.service.selectAccount(a)
  clock += 60_000
  const retry = await fallback.prepare(record, clock)
  expect(await retry!()).toBe(true)
  expect((await h.service.readSelection()).selectedAccountId).toBe(b)
  AGY_HOST_SELECTION.note(h.getVault())
  clock += 60_000
  const hitOnB = { ...record, launchedAccount: { ...record.launchedAccount, accountId: b } }
  expect(await fallback.prepare(hitOnB, clock)).toBeNull()
  expect((await h.service.readSelection()).selectedAccountId).toBe(b)
  clock += 300_001
  expect(await fallback.prepare(hitOnB, clock)).toBeNull()
  AGY_HOST_SELECTION.note({ accounts: [], selectedAccountId: null })
})
