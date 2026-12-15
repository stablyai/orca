import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { Store } from '../../persistence/loading-store/store'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { selectedUsageIds } from '../../rate-limits/service/service-types'
import { fetchCodexRateLimits } from '../../rate-limits/providers/codex/codex-fetcher'
import { accountCoolingDownOrSpent } from '../../runtime/agent-session/installation/usage-limit-usable-account'
import { createSettings } from '../runtime-home/runtime-home-settings-test-fixtures'
import {
  createCodexAccountRecord,
  createCodexAuthJson,
  createManagedAuth,
  createStore,
  getSharedRuntimeAuthProvenancePath,
  setupRuntimeHomeTest,
  teardownRuntimeHomeTest,
  testState
} from '../runtime-home/runtime-home-service-test-harness'

vi.mock(import('node:os'), async (importOriginal) => ({
  ...(await importOriginal()),
  homedir: () => testState.fakeHomeDir
}))

beforeEach(() => {
  setupRuntimeHomeTest()
  installFakeAppEnvironment({ getPath: () => testState.userDataDir })
})
afterEach(teardownRuntimeHomeTest)

it('refreshes usage for a saved selection whose runtime auth sync throws', async () => {
  const home = createManagedAuth(
    testState.userDataDir,
    'account-a',
    createCodexAuthJson('a@example.test', 'acct-a', 'a')
  )
  const store = createStore(
    createSettings({
      codexManagedAccounts: [
        createCodexAccountRecord('account-a', 'a@example.test', 'acct-a', home)
      ]
    })
  )
  const refreshedWhileSelected: unknown[] = []
  const rateLimits = {
    refreshForCodexAccountChange: async () => {
      refreshedWhileSelected.push(store.getSettings().activeCodexManagedAccountId)
    }
  }
  const { CodexRuntimeHomeService } = await import('../runtime-home-service')
  const { CodexAccountService } = await import('../service')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: account code reads only getSettings and updateSettings, which the double implements; Store is a class.
  const accountStore = store as unknown as Store
  const service = new CodexAccountService(
    accountStore,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selecting calls only refreshForCodexAccountChange; RateLimitService is a class.
    rateLimits as unknown as RateLimitService,
    new CodexRuntimeHomeService(accountStore)
  )
  // A directory here makes the provenance write fail.
  rmSync(getSharedRuntimeAuthProvenancePath(), { force: true })
  mkdirSync(getSharedRuntimeAuthProvenancePath())

  await expect(service.selectAccount('account-a')).rejects.toThrow()

  expect(store.getSettings().activeCodexManagedAccountId).toBe('account-a')
  expect(refreshedWhileSelected).toEqual(['account-a'])
})

vi.mock('../../rate-limits/providers/codex/codex-fetcher', () => ({
  fetchCodexRateLimits: vi.fn()
}))
vi.mock('../login/codex-login-session', () => ({
  runCodexLoginSession: async (home: string) => {
    writeFileSync(join(home, 'auth.json'), createCodexAuthJson('new@example.test', 'new', 'new'))
  }
}))

const slot = { accountId: 'b', runtime: 'host', wslDistro: null } as const
const spent: ProviderRateLimits = {
  provider: 'codex',
  status: 'ok',
  updatedAt: 1000,
  error: null,
  session: { usedPercent: 100, windowMinutes: 300, resetsAt: null, resetDescription: null },
  weekly: null,
  usageMetadata: { readingAccount: slot }
}

it.each([true, false])(
  'keeps only the current login’s quota through an offline refresh (replace %s)',
  async (replace) => {
    const home = createManagedAuth(
      testState.userDataDir,
      'b',
      createCodexAuthJson('old@example.test', 'old', 'old')
    )
    const account = createCodexAccountRecord('b', 'old@example.test', 'old', home)
    const store = createStore(createSettings({ codexManagedAccounts: [account] }))
    const { RateLimitService: Usage } = await import('../../rate-limits/service/rate-limit-service')
    class TestUsage extends Usage {
      settled() {
        return this.waitForFetchIdle()
      }
    }
    const usage = new TestUsage()
    usage.setCodexHomePathResolver(() => ({
      kind: 'ready',
      codexHomePath: home,
      readingAccount: slot
    }))
    usage.setInactiveCodexAccountsResolver((selected) => {
      const host = store.getSettings().activeCodexManagedAccountId
      selectedUsageIds({ host, wsl: {} }, [account], 'system', selected)
      return host === 'b'
        ? []
        : [
            {
              id: 'b',
              readingAccount: slot,
              resolveHome: () => ({ kind: 'ready', managedHomePath: home })
            }
          ]
    })
    const started = Promise.withResolvers<void>()
    const refresh = Promise.withResolvers<ProviderRateLimits>()
    vi.mocked(fetchCodexRateLimits)
      .mockResolvedValueOnce(spent)
      .mockImplementationOnce(() => {
        started.resolve()
        return refresh.promise
      })
    await usage.fetchInactiveCodexAccountsOnOpen(true)
    const blocked = () =>
      accountCoolingDownOrSpent(
        'b',
        'b',
        undefined,
        usage.cachedAccountUsage('codex', true),
        3000,
        undefined,
        store.getSettings().codexManagedAccounts[0]!.lastAuthenticatedAt
      )
    expect(blocked()).toBeNull()
    store.updateSettings({
      activeCodexManagedAccountId: 'b',
      activeCodexManagedAccountIdsByRuntime: { host: 'b', wsl: {} }
    })
    await usage.refreshForCodexAccountChange(undefined, undefined, { skipFetch: true })
    expect(blocked()).toBeNull()
    if (replace) {
      const { CodexRuntimeHomeService } = await import('../runtime-home-service')
      const { CodexAccountService } = await import('../service')
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the settings fixture implements the store operations used here.
      const accountStore = store as unknown as Store
      const accounts = new CodexAccountService(
        accountStore,
        usage,
        new CodexRuntimeHomeService(accountStore)
      )
      await accounts.reauthenticateAccount('b')
      expect(store.getSettings().codexManagedAccounts[0]?.email).toBe('new@example.test')
    } else {
      void usage.refreshForCodexAccountChange()
    }
    await started.promise
    expect(blocked()).toBe(replace ? undefined : null)
    refresh.resolve({
      ...spent,
      session: null,
      status: 'error',
      error: 'offline',
      updatedAt: 3000,
      usageMetadata: { attemptedAccount: slot }
    })
    await usage.settled()
    expect(usage.usageReading('codex')?.status).toBe('error')
    expect(blocked()).toBe(replace ? undefined : null)
  }
)

it('discards an evicted login’s late preview without dropping its sibling', async () => {
  const { RateLimitService: Usage } = await import('../../rate-limits/service/rate-limit-service')
  const usage = new Usage()
  usage.setInactiveCodexAccountsResolver(() =>
    ['b', 'c'].map((id) => ({
      id,
      resolveHome: () => ({
        kind: 'ready' as const,
        managedHomePath: join(testState.userDataDir, id),
        backendUsageOnly: true
      })
    }))
  )
  const started = Promise.withResolvers<void>()
  const preview = Promise.withResolvers<ProviderRateLimits>()
  vi.mocked(fetchCodexRateLimits)
    .mockImplementationOnce(() => {
      started.resolve()
      return preview.promise
    })
    .mockResolvedValueOnce({
      ...spent,
      usageMetadata: { readingAccount: { ...slot, accountId: 'c' } }
    })
  const pass = usage.fetchInactiveCodexAccountsOnOpen(true)
  await started.promise
  usage.evictInactiveCodexCache('b')
  preview.resolve(spent)
  await pass
  expect(
    [...usage.cachedAccountUsage('codex', true).values()].map(
      (r) => r.usageMetadata?.readingAccount?.accountId
    )
  ).toEqual(['c'])
})
