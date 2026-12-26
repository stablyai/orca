import { existsSync, readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { CODEX_PROFILE_POINTER_ENV } from '#shared/agent-accounts/codex/codex-profile-routing'
import type { Store } from '../../persistence/loading-store/store'
import { codexHostProfilePointerPath } from './codex-profile-pointer'
import { createSettings } from './runtime-home-settings-test-fixtures'
import {
  createCodexAccountRecord,
  createCodexAuthJson,
  createManagedAuth,
  createStore,
  setupRuntimeHomeTest,
  teardownRuntimeHomeTest,
  testState
} from './runtime-home-service-test-harness'

vi.mock('electron', () => ({
  app: {
    getPath: () => testState.userDataDir
  }
}))
beforeEach(() => installFakeAppEnvironment({ getPath: () => testState.userDataDir }))

vi.mock(import('node:os'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    homedir: () => testState.fakeHomeDir
  }
})

function asStore(store: ReturnType<typeof createStore>): Store {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CodexRuntimeHomeService reads only getSettings and updateSettings, which the test double implements.
  return store as unknown as Store
}

describe('ORCA_CODEX_PROFILE_POINTER selection pointer contract', () => {
  beforeEach(() => {
    setupRuntimeHomeTest()
  })

  afterEach(() => {
    teardownRuntimeHomeTest()
  })

  it('rewrites the host pointer file across account switches, system default, and last-account removal', async () => {
    const { CodexRuntimeHomeService } = await import('../runtime-home-service')
    const homeA = createManagedAuth(
      testState.userDataDir,
      'account-a',
      createCodexAuthJson('a@example.com', 'acct-a', 'refresh-a')
    )
    const homeB = createManagedAuth(
      testState.userDataDir,
      'account-b',
      createCodexAuthJson('b@example.com', 'acct-b', 'refresh-b')
    )
    const accountA = createCodexAccountRecord('account-a', 'a@example.com', 'acct-a', homeA)
    const accountB = createCodexAccountRecord('account-b', 'b@example.com', 'acct-b', homeB)
    const settings = createSettings({
      codexManagedAccounts: [accountA, accountB],
      activeCodexManagedAccountId: 'account-a',
      activeCodexManagedAccountIdsByRuntime: { host: 'account-a', wsl: {} }
    })
    const store = createStore(settings)
    const pointerPath = codexHostProfilePointerPath(testState.userDataDir)

    const service = new CodexRuntimeHomeService(asStore(store))
    await service.waitForSelectionPointer()
    expect(readFileSync(pointerPath, 'utf8')).toBe(homeA)

    store.updateSettings({
      activeCodexManagedAccountId: 'account-b',
      activeCodexManagedAccountIdsByRuntime: { host: 'account-b', wsl: {} }
    })
    await service.syncForCurrentSelection()
    expect(readFileSync(pointerPath, 'utf8')).toBe(homeB)

    store.updateSettings({
      activeCodexManagedAccountId: null,
      activeCodexManagedAccountIdsByRuntime: { host: null, wsl: {} }
    })
    await service.syncForCurrentSelection()
    expect(readFileSync(pointerPath, 'utf8')).toBe('')

    store.updateSettings({
      codexManagedAccounts: [],
      activeCodexManagedAccountId: null,
      activeCodexManagedAccountIdsByRuntime: { host: null, wsl: {} }
    })
    await service.syncForCurrentSelection()
    expect(existsSync(pointerPath)).toBe(false)
  })

  it('exports ORCA_CODEX_PROFILE_POINTER to host terminals and strips it for WSL spawns', async () => {
    const { buildPtyHostEnv } = await import('../../ipc/pty/host-env/assembly')
    const expectedPointer = codexHostProfilePointerPath(testState.userDataDir)

    const hostEnv = buildPtyHostEnv(
      'pty-host',
      { HOME: testState.fakeHomeDir },
      {
        isPackaged: false,
        userDataPath: testState.userDataDir,
        selectedCodexHomePath: null,
        agentStatusHooksEnabled: false
      }
    )
    expect(hostEnv[CODEX_PROFILE_POINTER_ENV]).toBe(expectedPointer)

    const wslEnv = buildPtyHostEnv(
      'pty-wsl',
      { HOME: testState.fakeHomeDir, [CODEX_PROFILE_POINTER_ENV]: expectedPointer },
      {
        isPackaged: false,
        userDataPath: testState.userDataDir,
        selectedCodexHomePath: null,
        isWsl: true,
        agentStatusHooksEnabled: false
      }
    )
    expect(wslEnv[CODEX_PROFILE_POINTER_ENV]).toBeUndefined()
  })
})
