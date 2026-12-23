import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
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

async function accountServiceFor(home: string, savedAccountId = 'acct-a') {
  const store = createStore(
    createSettings({
      codexManagedAccounts: [
        createCodexAccountRecord('account-a', 'a@example.test', savedAccountId, home)
      ]
    })
  )
  const { CodexRuntimeHomeService } = await import('../runtime-home-service')
  const { CodexAccountService } = await import('../service')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: account code reads only getSettings and updateSettings, which the double implements; Store is a class.
  const accountStore = store as unknown as Store
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: removing an unselected row calls only the cache eviction; RateLimitService is a class.
  const rateLimits = { evictInactiveCodexCache: () => {} } as unknown as RateLimitService
  const service = new CodexAccountService(
    accountStore,
    rateLimits,
    new CodexRuntimeHomeService(accountStore)
  )
  const ids = () => store.getSettings().codexManagedAccounts.map((account) => account.id)
  return { service, ids }
}

it.each([
  ['signed in again as someone else', createCodexAuthJson('b@example.test', 'acct-b', 'b')],
  ['holding a login with no readable email', JSON.stringify({ OPENAI_API_KEY: 'sk-test' })]
])('refuses a confirmed removal of a row whose home is %s', async (_case, auth) => {
  const home = createManagedAuth(testState.userDataDir, 'account-a', auth)
  const { service, ids } = await accountServiceFor(home)

  await expect(service.removeAccount('account-a', 'a@example.test')).rejects.toThrow(
    'Nothing was removed'
  )

  expect(ids()).toEqual(['account-a'])
  expect(existsSync(join(home, 'auth.json'))).toBe(true)
})

it.each([
  ['after the row was relabelled to another workspace of the same email', 'acct-a'],
  ['that names no workspace, so cannot tell the logins of one email apart', null]
])('refuses a confirmed removal %s', async (_case, expectedWorkspace) => {
  const home = createManagedAuth(
    testState.userDataDir,
    'account-a',
    createCodexAuthJson('a@example.test', 'acct-b', 'b')
  )
  const { service, ids } = await accountServiceFor(home, 'acct-b')

  await expect(
    service.removeAccount('account-a', 'a@example.test', expectedWorkspace)
  ).rejects.toThrow('Nothing was removed')

  expect(ids()).toEqual(['account-a'])
  expect(existsSync(join(home, 'auth.json'))).toBe(true)
})

it('removes a confirmed row whose home is already gone', async () => {
  const home = createManagedAuth(testState.userDataDir, 'account-a', '{}')
  rmSync(home, { recursive: true })
  const { service, ids } = await accountServiceFor(home)

  const state = await service.removeAccount('account-a', 'a@example.test')

  expect(ids()).toEqual([])
  expect(state.cleanupWarning).toBeUndefined()
})

it('finishes a confirmed removal whose cleanup ran but whose row outlived it', async () => {
  const home = createManagedAuth(testState.userDataDir, 'account-a', '{}')
  writeFileSync(join(home, 'history.jsonl'), '{}\n')
  // What a finished cleanup leaves when history keeps the home: no login and no ownership marker.
  rmSync(join(home, 'auth.json'))
  rmSync(join(home, '.orca-managed-home'))
  const { service, ids } = await accountServiceFor(home)

  await service.removeAccount('account-a', 'a@example.test')

  expect(ids()).toEqual([])
  expect(existsSync(join(home, 'history.jsonl'))).toBe(true)
})
