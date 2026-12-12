import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdirSync, rmSync } from 'node:fs'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { Store } from '../../persistence/loading-store/store'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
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
