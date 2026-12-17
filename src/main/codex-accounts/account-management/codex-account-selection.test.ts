import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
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

it('refuses to remove a row that was signed in again as someone else after the removal was confirmed', async () => {
  // Signed in again as b@ under the same row ID; the phone confirmed removing a@.
  const home = createManagedAuth(
    testState.userDataDir,
    'account-a',
    createCodexAuthJson('b@example.test', 'acct-b', 'b')
  )
  const store = createStore(
    createSettings({
      codexManagedAccounts: [
        createCodexAccountRecord('account-a', 'a@example.test', 'acct-a', home)
      ]
    })
  )
  const { CodexRuntimeHomeService } = await import('../runtime-home-service')
  const { CodexAccountService } = await import('../service')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: account code reads only getSettings and updateSettings, which the double implements; Store is a class.
  const accountStore = store as unknown as Store
  const service = new CodexAccountService(
    accountStore,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refused removal reaches no usage method; RateLimitService is a class.
    {} as unknown as RateLimitService,
    new CodexRuntimeHomeService(accountStore)
  )

  await expect(service.removeAccount('account-a', 'a@example.test')).rejects.toThrow(
    'Nothing was removed'
  )

  expect(store.getSettings().codexManagedAccounts.map((account) => account.id)).toEqual([
    'account-a'
  ])
  expect(existsSync(join(home, 'auth.json'))).toBe(true)
})
