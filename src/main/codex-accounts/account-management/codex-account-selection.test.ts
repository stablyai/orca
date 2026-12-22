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

it('prunes dead pane bindings for a removed account while preserving live panes', async () => {
  const previousUserDataPath = process.env.ORCA_USER_DATA_PATH
  process.env.ORCA_USER_DATA_PATH = testState.userDataDir
  const { _internals, getCodexPaneAccount, recordCodexPaneAccount } =
    await import('../../codex/configuration/homes/codex-pane-account-registry')
  _internals.resetCache()
  try {
    const home = createManagedAuth(
      testState.userDataDir,
      'account-a',
      createCodexAuthJson('a@example.test', 'acct-a', 'a')
    )
    const store = createStore(
      createSettings({
        activeCodexManagedAccountId: 'account-a',
        codexManagedAccounts: [
          createCodexAccountRecord('account-a', 'a@example.test', 'acct-a', home)
        ]
      })
    )
    const rateLimits = {
      evictInactiveCodexCache: () => {},
      deleteAccountReadings: () => {},
      refreshForCodexAccountChange: async () => {}
    }
    const { CodexRuntimeHomeService } = await import('../runtime-home-service')
    const { CodexAccountService } = await import('../service')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: account code reads only getSettings and updateSettings, which the double implements; Store is a class.
    const accountStore = store as unknown as Store
    const service = new CodexAccountService(
      accountStore,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: remove calls only evictInactiveCodexCache, deleteAccountReadings, and refreshForCodexAccountChange; RateLimitService is a class.
      rateLimits as unknown as RateLimitService,
      new CodexRuntimeHomeService(accountStore),
      { listLiveCodexPtyIds: async () => ['live-a'] }
    )
    recordCodexPaneAccount('dead-a', {
      selectionKey: 'host',
      accountId: 'account-a',
      homeRoute: 'account-home'
    })
    recordCodexPaneAccount('live-a', {
      selectionKey: 'host',
      accountId: 'account-a',
      homeRoute: 'account-home'
    })

    await service.removeAccount('account-a')

    expect(getCodexPaneAccount('dead-a')).toBeNull()
    expect(getCodexPaneAccount('live-a')).toMatchObject({ accountId: 'account-a' })
  } finally {
    _internals.resetCache()
    if (previousUserDataPath === undefined) {
      delete process.env.ORCA_USER_DATA_PATH
    } else {
      process.env.ORCA_USER_DATA_PATH = previousUserDataPath
    }
  }
})
