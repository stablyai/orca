import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyRateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { ClaudeAccountService } from '../../claude-accounts/service'
import { normalizeClaudeRuntimeSelection } from '../../claude-accounts/selection/runtime-selection'
import { CodexAccountService } from '../../codex-accounts/service'
import { normalizeCodexRuntimeSelection } from '../../codex-accounts/account-management/runtime-selection'
import { CodexRuntimeHomeService } from '../../codex-accounts/runtime-home-service'
import {
  createCodexAuthJson,
  createManagedAuth
} from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import {
  closeTestStores,
  createStore,
  testState,
  writeDataFile
} from '../../persistence/persistence-test-harness'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { RuntimeAccountController } from '../../runtime/agent-session/environment/runtime-account-controller'
import { registerClaudeAccountIpcHandlers } from '../../ipc/accounts/claude-accounts'
import { registerCodexAccountHandlers } from '../../ipc/accounts/codex-accounts'
import type { IpcHandleListener, IpcHandleRegistrar } from '../../ipc/lazy-ipc-handle-group'

const homeState = vi.hoisted(() => ({ homeDir: '' }))
let previousUserDataPath: string | undefined

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

vi.mock(import('node:os'), async (importOriginal) => ({
  ...(await importOriginal()),
  homedir: () => homeState.homeDir || tmpdir()
}))

// Listing Claude accounts must never reach the real Keychain.
vi.mock('../../macos-keychain/generic-password', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readKeychainPassword: async () => null
}))

function claudeAccount(
  id: string,
  extra: Partial<ClaudeManagedAccount> = {}
): ClaudeManagedAccount {
  return {
    id,
    email: `${id}@example.test`,
    managedAuthPath: '',
    managedAuthRuntime: 'host',
    wslDistro: null,
    authMethod: 'subscription-oauth',
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1,
    ...extra
  }
}

function codexAccount(
  id: string,
  managedHomePath: string,
  extra: Partial<CodexManagedAccount> = {}
): CodexManagedAccount {
  return {
    id,
    email: `${id}@example.test`,
    managedHomePath,
    managedHomeRuntime: 'host',
    wslDistro: null,
    providerAccountId: `acct-${id}`,
    workspaceLabel: null,
    workspaceAccountId: `acct-${id}`,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1,
    ...extra
  }
}

function createClaudeService(
  store: ReturnType<typeof createStore>,
  syncForCurrentSelection = vi.fn(async () => {})
) {
  return new ClaudeAccountService(
    store,
    {
      evictInactiveClaudeCache: vi.fn(),
      refreshForClaudeAccountChange: vi.fn(async () => createEmptyRateLimitState())
    },
    {
      router: {
        accountHome: (id: string) => join(testState.dir, 'claude-homes', id),
        userConfigDir: () => join(testState.dir, 'claude-personal'),
        systemDefaultHome: () => join(testState.dir, 'claude-personal'),
        copiedLoginIntoSystemDefault: () => false,
        coveredBySystemDefault: () => true,
        userHome: homeState.homeDir,
        systemDefaultLoginAsync: async () => null
      },
      syncForCurrentSelection,
      publishAll: vi.fn(async () => {}),
      prepareAccountFolder: vi.fn(),
      removeAccountFolder: vi.fn(async () => {}),
      getRuntimeConfigDir: () => join(testState.dir, 'claude-personal')
    }
  )
}

function createCodexHarness(store: ReturnType<typeof createStore>) {
  const rateLimits = {
    refreshForCodexAccountChange: vi.fn(async () => createEmptyRateLimitState()),
    evictInactiveCodexCache: vi.fn(),
    deleteAccountReadings: vi.fn()
  }
  const runtimeHome = new CodexRuntimeHomeService(store)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CodexAccountService only calls the three stubbed methods during selection/registration/removal; RateLimitService is a class.
  const rateLimitService = rateLimits as unknown as RateLimitService
  const service = new CodexAccountService(store, rateLimitService, runtimeHome)
  return { service, runtimeHome, rateLimits }
}

function createIpcRegistry() {
  const handlers = new Map<string, IpcHandleListener>()
  const registrar: IpcHandleRegistrar = {
    handle: (channel, listener) => {
      handlers.set(channel, listener)
    }
  }
  return {
    registrar,
    invoke: (channel: string, arg?: unknown) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the account select handlers ignore the IpcMainInvokeEvent argument.
      handlers.get(channel)!(null as unknown as Parameters<IpcHandleListener>[0], arg)
  }
}

function createController(
  claudeAccounts: ClaudeAccountService,
  codexAccounts: CodexAccountService
) {
  const controller = new RuntimeAccountController()
  controller.setServices({
    claudeAccounts,
    codexAccounts,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: controller.selectClaude/selectCodex/selectCodexForTarget do not read rateLimits.
    rateLimits: {} as RateLimitService
  })
  return controller
}

describe('host account pick provenance', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-host-pick-data-'))
    homeState.homeDir = mkdtempSync(join(tmpdir(), 'orca-host-pick-home-'))
    previousUserDataPath = process.env.ORCA_USER_DATA_PATH
    process.env.ORCA_USER_DATA_PATH = testState.dir
    mkdirSync(join(homeState.homeDir, '.codex'), { recursive: true })
  })

  afterEach(async () => {
    await closeTestStores()
    if (previousUserDataPath === undefined) {
      delete process.env.ORCA_USER_DATA_PATH
    } else {
      process.env.ORCA_USER_DATA_PATH = previousUserDataPath
    }
    rmSync(testState.dir, { recursive: true, force: true })
    rmSync(homeState.homeDir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('records Claude hostPick for every writer, preserves on WSL/sign-out/unselected removal, and rolls back both', async () => {
    const wslAccount = claudeAccount('wsl-1', {
      managedAuthPath:
        '\\\\wsl$\\Ubuntu\\home\\u\\.local\\share\\orca\\claude-profiles\\wsl-1\\home',
      managedAuthRuntime: 'wsl',
      wslDistro: 'Ubuntu',
      wslLinuxAuthPath: '/home/u/.local/share/orca/claude-profiles/wsl-1/home'
    })
    writeDataFile({
      schemaVersion: 1,
      settings: {
        claudeManagedAccounts: [claudeAccount('a'), claudeAccount('b'), wslAccount]
      }
    })
    const store = createStore()
    const syncForCurrentSelection = vi.fn(async () => {})
    const claude = createClaudeService(store, syncForCurrentSelection)
    const { service: codex } = createCodexHarness(store)
    const controller = createController(claude, codex)
    const updateSpy = vi.spyOn(store, 'updateSettings')

    // Person pick writes host and hostPick in the same save, without keep.
    await claude.selectAccount('a')
    const selectionSaves = updateSpy.mock.calls.filter(
      ([patch]) => 'activeClaudeManagedAccountIdsByRuntime' in patch
    )
    expect(selectionSaves).toHaveLength(1)
    expect(selectionSaves[0]![0]).toMatchObject({
      activeClaudeManagedAccountId: 'a',
      activeClaudeManagedAccountIdsByRuntime: {
        host: 'a',
        wsl: {},
        hostPick: { id: 'a', by: 'person' }
      }
    })
    expect(store.getSettings().activeClaudeManagedAccountIdsByRuntime?.hostPick).toEqual({
      id: 'a',
      by: 'person'
    })
    expect(
      'keep' in (store.getSettings().activeClaudeManagedAccountIdsByRuntime?.hostPick ?? {})
    ).toBe(false)

    // Automatic switch (and onward steps via selectHostAccountIfIdle) writes automatic.
    await vi.waitFor(() => expect(claude.accountMutationIdle()).toBe(true))
    await claude.selectHostAccountIfIdle('b', () => {})
    expect(store.getSettings().activeClaudeManagedAccountIdsByRuntime?.hostPick).toEqual({
      id: 'b',
      by: 'automatic'
    })

    // Answering an Ask over RPC selects nothing and leaves the automatic marker alone.
    await controller.selectClaude('a', { answersAsk: true })
    expect(store.getSettings().activeClaudeManagedAccountIdsByRuntime).toEqual({
      host: 'b',
      wsl: {},
      hostPick: { id: 'b', by: 'automatic' }
    })

    // Picking the already-selected account by hand records person.
    await claude.selectAccount('b')
    expect(store.getSettings().activeClaudeManagedAccountIdsByRuntime?.hostPick).toEqual({
      id: 'b',
      by: 'person'
    })

    // RPC select (CLI, phone, paired client) records person for System default too.
    await controller.selectClaude(null, { movesRunningSessions: true })
    expect(store.getSettings().activeClaudeManagedAccountIdsByRuntime).toEqual({
      host: null,
      wsl: {},
      hostPick: { id: null, by: 'person' }
    })

    // IPC select (Settings, status bar) records person for host and leaves WSL without a marker.
    const ipc = createIpcRegistry()
    registerClaudeAccountIpcHandlers(claude, async () => undefined, ipc.registrar)
    await ipc.invoke('claudeAccounts:select', { accountId: 'a' })
    await ipc.invoke('claudeAccounts:select', {
      accountId: 'wsl-1',
      runtime: 'wsl',
      wslDistro: 'Ubuntu'
    })
    expect(store.getSettings().activeClaudeManagedAccountIdsByRuntime).toEqual({
      host: 'a',
      wsl: { Ubuntu: 'wsl-1' },
      hostPick: { id: 'a', by: 'person' }
    })

    // Rollback on select failure restores both previous host and previous hostPick.
    await vi.waitFor(() => expect(claude.accountMutationIdle()).toBe(true))
    await claude.selectHostAccountIfIdle('b', () => {})
    syncForCurrentSelection.mockRejectedValueOnce(new Error('sync failed'))
    await expect(claude.selectAccount('a')).rejects.toThrow('sync failed')
    expect(store.getSettings().activeClaudeManagedAccountIdsByRuntime).toEqual({
      host: 'b',
      wsl: { Ubuntu: 'wsl-1' },
      hostPick: { id: 'b', by: 'automatic' }
    })

    // Sign-out leaves the marker because b is still selected.
    await claude.markAccountSignedOut('b', 100)
    expect(store.getSettings().activeClaudeManagedAccountIdsByRuntime?.hostPick).toEqual({
      id: 'b',
      by: 'automatic'
    })

    // Removing an unselected account keeps b's marker; rollback on selected removal restores both.
    await claude.removeAccount('a')
    expect(store.getSettings().activeClaudeManagedAccountIdsByRuntime?.hostPick).toEqual({
      id: 'b',
      by: 'automatic'
    })
    syncForCurrentSelection.mockRejectedValueOnce(new Error('remove sync failed'))
    await expect(claude.removeAccount('b')).rejects.toThrow('remove sync failed')
    expect(store.getSettings().activeClaudeManagedAccountIdsByRuntime).toEqual({
      host: 'b',
      wsl: { Ubuntu: 'wsl-1' },
      hostPick: { id: 'b', by: 'automatic' }
    })

    // Removing the selected host account drops the marker.
    await claude.removeAccount('b')
    expect(store.getSettings().activeClaudeManagedAccountIdsByRuntime).toEqual({
      host: null,
      wsl: { Ubuntu: 'wsl-1' }
    })

    // Pruning invalid WSL keeps hostPick; pruning invalid host drops hostPick.
    store.updateSettings({
      claudeManagedAccounts: [claudeAccount('a')],
      activeClaudeManagedAccountId: 'a',
      activeClaudeManagedAccountIdsByRuntime: {
        host: 'a',
        wsl: { Ubuntu: 'gone-wsl' },
        hostPick: { id: 'a', by: 'person' }
      }
    })
    claude.listAccounts()
    expect(store.getSettings().activeClaudeManagedAccountIdsByRuntime).toEqual({
      host: 'a',
      wsl: { Ubuntu: null },
      hostPick: { id: 'a', by: 'person' }
    })

    store.updateSettings({ claudeManagedAccounts: [] })
    claude.listAccounts()
    expect(store.getSettings().activeClaudeManagedAccountIdsByRuntime).toEqual({
      host: null,
      wsl: { Ubuntu: null }
    })
  })

  it('records Codex hostPick for every writer, handles add/reauth/repair/pruning, and rolls back add', async () => {
    const homeA = createManagedAuth(
      testState.dir,
      'account-a',
      createCodexAuthJson('account-a@example.test', 'acct-account-a', 'tok-a')
    )
    const homeB = createManagedAuth(
      testState.dir,
      'account-b',
      createCodexAuthJson('account-b@example.test', 'acct-account-b', 'tok-b')
    )
    const wslAccount = codexAccount('wsl-1', '\\\\wsl$\\Ubuntu\\home\\u\\.orca-codex\\wsl-1', {
      managedHomeRuntime: 'wsl',
      wslDistro: 'Ubuntu',
      wslLinuxHomePath: '/home/u/.orca-codex/wsl-1'
    })
    writeDataFile({
      schemaVersion: 1,
      settings: {
        codexManagedAccounts: [
          codexAccount('account-a', homeA),
          codexAccount('account-b', homeB),
          wslAccount
        ]
      }
    })
    const store = createStore()
    const { service: codex, runtimeHome } = createCodexHarness(store)
    const claude = createClaudeService(store)
    const controller = createController(claude, codex)
    const updateSpy = vi.spyOn(store, 'updateSettings')

    // Person pick writes host and hostPick in one save, with no keep.
    await codex.selectAccount('account-a')
    const saves = updateSpy.mock.calls.filter(
      ([patch]) => 'activeCodexManagedAccountIdsByRuntime' in patch
    )
    expect(saves).toHaveLength(1)
    expect(saves[0]![0]).toEqual({
      activeCodexManagedAccountId: 'account-a',
      activeCodexManagedAccountIdsByRuntime: {
        host: 'account-a',
        wsl: {},
        hostPick: { id: 'account-a', by: 'person' }
      }
    })

    // Automatic switch writes automatic; a throwing beforeCommit writes nothing.
    await vi.waitFor(() => expect(codex.accountMutationIdle()).toBe(true))
    await codex.selectHostAccountIfIdle('account-b', () => {})
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime?.hostPick).toEqual({
      id: 'account-b',
      by: 'automatic'
    })
    await vi.waitFor(() => expect(codex.accountMutationIdle()).toBe(true))
    await expect(
      codex.selectHostAccountIfIdle('account-a', () => {
        throw new Error('superseded')
      })
    ).rejects.toThrow('superseded')
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime).toEqual({
      host: 'account-b',
      wsl: {},
      hostPick: { id: 'account-b', by: 'automatic' }
    })

    // Picking the already-selected account by hand records person.
    await codex.selectAccount('account-b')
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime?.hostPick).toEqual({
      id: 'account-b',
      by: 'person'
    })

    // IPC select (Settings, status bar) and RPC selectCodex/selectCodexForTarget (CLI, phone, paired client).
    const ipc = createIpcRegistry()
    registerCodexAccountHandlers(codex, () => store.getSettings(), ipc.registrar, {
      registerStartupListeners: false
    })
    await ipc.invoke('codexAccounts:select', { accountId: 'account-a' })
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime?.hostPick).toEqual({
      id: 'account-a',
      by: 'person'
    })
    await controller.selectCodex(null)
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime).toEqual({
      host: null,
      wsl: {},
      hostPick: { id: null, by: 'person' }
    })
    await controller.selectCodexForTarget('account-a', { runtime: 'host' })
    await controller.selectCodexForTarget('wsl-1', { runtime: 'wsl', wslDistro: 'Ubuntu' })
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime).toEqual({
      host: 'account-a',
      wsl: { Ubuntu: 'wsl-1' },
      hostPick: { id: 'account-a', by: 'person' }
    })

    // Adding a host account records person; sync failure rolls back both host and hostPick.
    const sourceHomeC = join(testState.dir, 'import-c')
    mkdirSync(sourceHomeC, { recursive: true })
    writeFileSync(
      join(sourceHomeC, 'auth.json'),
      createCodexAuthJson('c@example.test', 'acct-c', 'tok-c'),
      'utf-8'
    )
    await vi.waitFor(() => expect(codex.accountMutationIdle()).toBe(true))
    await codex.selectHostAccountIfIdle('account-b', () => {})
    const syncSpy = vi.spyOn(runtimeHome, 'syncForCurrentSelection').mockImplementationOnce(() => {
      throw new Error('sync exploded')
    })
    await expect(codex.addAccountFromHome(sourceHomeC, { runtime: 'host' })).rejects.toThrow(
      'sync exploded'
    )
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime).toEqual({
      host: 'account-b',
      wsl: { Ubuntu: 'wsl-1' },
      hostPick: { id: 'account-b', by: 'automatic' }
    })
    syncSpy.mockRestore()

    const addedState = await codex.addAccountFromHome(sourceHomeC, { runtime: 'host' })
    const addedId = addedState.activeAccountId
    expect(addedId).toBeTruthy()
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime?.hostPick).toEqual({
      id: addedId,
      by: 'person'
    })

    // Sign-out leaves marker because addedId is still selected.
    await codex.markAccountSignedOut(addedId!, 100)
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime?.hostPick).toEqual({
      id: addedId,
      by: 'person'
    })

    // Removing unselected keeps marker; removing selected drops marker.
    await codex.removeAccount('account-b')
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime?.hostPick).toEqual({
      id: addedId,
      by: 'person'
    })
    await codex.removeAccount(addedId!)
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime).toEqual({
      host: null,
      wsl: { Ubuntu: 'wsl-1' }
    })

    // Repair path 1: invalid self-contained home cleared by syncForCurrentSelection drops marker.
    await codex.selectAccount('account-a')
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime?.hostPick).toEqual({
      id: 'account-a',
      by: 'person'
    })
    rmSync(homeA, { recursive: true, force: true })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    runtimeHome.syncForCurrentSelection()
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime).toEqual({
      host: null,
      wsl: { Ubuntu: 'wsl-1' }
    })

    // Repair path 2: missing host account cleared in syncForCurrentSelection drops marker.
    store.updateSettings({
      activeCodexManagedAccountId: 'missing-id',
      activeCodexManagedAccountIdsByRuntime: {
        host: 'missing-id',
        wsl: { Ubuntu: 'wsl-1' },
        hostPick: { id: 'missing-id', by: 'person' }
      }
    })
    runtimeHome.syncForCurrentSelection()
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime).toEqual({
      host: null,
      wsl: { Ubuntu: 'wsl-1' }
    })
    warnSpy.mockRestore()

    // Pruning invalid WSL keeps hostPick; pruning invalid host drops hostPick.
    mkdirSync(homeA, { recursive: true })
    writeFileSync(
      join(homeA, 'auth.json'),
      createCodexAuthJson('account-a@example.test', 'acct-account-a', 'tok-a'),
      'utf-8'
    )
    store.updateSettings({
      codexManagedAccounts: [codexAccount('account-a', homeA)],
      activeCodexManagedAccountId: 'account-a',
      activeCodexManagedAccountIdsByRuntime: {
        host: 'account-a',
        wsl: { Ubuntu: 'deleted-wsl' },
        hostPick: { id: 'account-a', by: 'automatic' }
      }
    })
    await codex.listAccounts()
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime).toEqual({
      host: 'account-a',
      wsl: { Ubuntu: null },
      hostPick: { id: 'account-a', by: 'automatic' }
    })

    store.updateSettings({ codexManagedAccounts: [] })
    await codex.listAccounts()
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime).toEqual({
      host: null,
      wsl: { Ubuntu: null }
    })
  })

  it('reauthenticate sets person only when activating empty host, otherwise preserves prior hostPick', async () => {
    const homeA = createManagedAuth(
      testState.dir,
      'account-a',
      createCodexAuthJson('account-a@example.test', 'acct-account-a', 'tok-a')
    )
    const homeB = createManagedAuth(
      testState.dir,
      'account-b',
      createCodexAuthJson('account-b@example.test', 'acct-account-b', 'tok-b')
    )
    writeDataFile({
      schemaVersion: 1,
      settings: {
        codexManagedAccounts: [codexAccount('account-a', homeA), codexAccount('account-b', homeB)]
      }
    })
    const store = createStore()
    const { service: codex, runtimeHome } = createCodexHarness(store)
    const login = (stagingHome: string) => {
      writeFileSync(
        join(stagingHome, 'auth.json'),
        createCodexAuthJson('account-a@example.test', 'acct-account-a', 'tok-a-2'),
        'utf-8'
      )
      return Promise.resolve()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spying on private runCodexLogin lets reauthenticate run real registration and staging commit without spawning the CLI.
    const codexWithLogin = codex as unknown as { runCodexLogin: (home: string) => Promise<void> }
    const loginSpy = vi.spyOn(codexWithLogin, 'runCodexLogin').mockImplementation(login)

    // Activating from empty selection records person.
    await codex.reauthenticateAccount('account-a', { activateIfSelectionWasEmpty: true })
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime).toEqual({
      host: 'account-a',
      wsl: {},
      hostPick: { id: 'account-a', by: 'person' }
    })

    // Reauthenticating while another account is selected via automatic keeps that automatic marker,
    // even if background sync cleared the host selection while login was open.
    await vi.waitFor(() => expect(codex.accountMutationIdle()).toBe(true))
    await codex.selectHostAccountIfIdle('account-b', () => {})
    loginSpy.mockImplementationOnce((stagingHome: string) => {
      store.updateSettings({
        activeCodexManagedAccountId: null,
        activeCodexManagedAccountIdsByRuntime: { host: null, wsl: {} }
      })
      return login(stagingHome)
    })
    await codex.reauthenticateAccount('account-a')
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime).toEqual({
      host: 'account-b',
      wsl: {},
      hostPick: { id: 'account-b', by: 'automatic' }
    })
    void runtimeHome
  })

  it('reloads hostPick from disk, ignores unknown/malformed values, and handles downgrade and back', async () => {
    const homeA = createManagedAuth(
      testState.dir,
      'a',
      createCodexAuthJson('a@example.test', 'acct-a', 'tok-a')
    )
    const homeB = createManagedAuth(
      testState.dir,
      'b',
      createCodexAuthJson('b@example.test', 'acct-b', 'tok-b')
    )
    writeDataFile({
      schemaVersion: 1,
      settings: {
        claudeManagedAccounts: [claudeAccount('a'), claudeAccount('b')],
        codexManagedAccounts: [codexAccount('a', homeA), codexAccount('b', homeB)]
      }
    })

    // Save person and automatic picks, flush to disk, close, and reopen.
    const store1 = createStore()
    const claude1 = createClaudeService(store1)
    const { service: codex1 } = createCodexHarness(store1)
    await claude1.selectAccount('a')
    await codex1.selectHostAccountIfIdle('b', () => {})
    await store1.flushAsync()
    await closeTestStores()

    const store2 = createStore()
    expect(normalizeClaudeRuntimeSelection(store2.getSettings())).toEqual({
      host: 'a',
      wsl: {},
      hostPick: { id: 'a', by: 'person' }
    })
    expect(normalizeCodexRuntimeSelection(store2.getSettings())).toEqual({
      host: 'b',
      wsl: {},
      hostPick: { id: 'b', by: 'automatic' }
    })

    // Downgrade: an older Orca replaces the selection without hostPick on its next pick.
    store2.updateSettings({
      activeClaudeManagedAccountId: 'b',
      activeClaudeManagedAccountIdsByRuntime: { host: 'b', wsl: {} },
      activeCodexManagedAccountId: 'a',
      activeCodexManagedAccountIdsByRuntime: { host: 'a', wsl: {} }
    })
    await store2.flushAsync()
    await closeTestStores()

    // Upgrade back: no stale marker survives; a fresh pick writes the new marker.
    const store3 = createStore()
    expect(normalizeClaudeRuntimeSelection(store3.getSettings())).toEqual({ host: 'b', wsl: {} })
    expect(normalizeCodexRuntimeSelection(store3.getSettings())).toEqual({ host: 'a', wsl: {} })
    const claude3 = createClaudeService(store3)
    const { service: codex3 } = createCodexHarness(store3)
    await claude3.selectAccount('a')
    await codex3.selectAccount(null)
    await store3.flushAsync()
    await closeTestStores()

    const store4 = createStore()
    expect(normalizeClaudeRuntimeSelection(store4.getSettings())).toEqual({
      host: 'a',
      wsl: {},
      hostPick: { id: 'a', by: 'person' }
    })
    expect(normalizeCodexRuntimeSelection(store4.getSettings())).toEqual({
      host: null,
      wsl: {},
      hostPick: { id: null, by: 'person' }
    })
    await closeTestStores()

    // Valid keep: true on disk survives reload; unknown, malformed, or mismatched values are ignored.
    const invalidPicks: unknown[] = [
      { id: 'a', by: 'future-source' },
      { id: 'a', by: 'person', keep: false },
      { id: 'a', by: 'person', keep: 'yes' },
      { id: 42, by: 'person' },
      { id: '', by: 'person' },
      { by: 'person' },
      { id: 'b', by: 'person' },
      'person',
      null,
      []
    ]
    for (const badPick of invalidPicks) {
      const rawSettings = {
        activeClaudeManagedAccountId: 'a',
        activeClaudeManagedAccountIdsByRuntime: { host: 'a', wsl: {}, hostPick: badPick },
        activeCodexManagedAccountId: 'a',
        activeCodexManagedAccountIdsByRuntime: { host: 'a', wsl: {}, hostPick: badPick }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: intentionally feeds malformed persisted JSON into the runtime-selection normalizers.
      const settings = rawSettings as unknown as Partial<GlobalSettings>
      expect(normalizeClaudeRuntimeSelection(settings)).toEqual({ host: 'a', wsl: {} })
      expect(normalizeCodexRuntimeSelection(settings)).toEqual({ host: 'a', wsl: {} })
    }

    writeDataFile({
      schemaVersion: 1,
      settings: {
        claudeManagedAccounts: [claudeAccount('a')],
        activeClaudeManagedAccountId: 'a',
        activeClaudeManagedAccountIdsByRuntime: {
          host: 'a',
          wsl: {},
          hostPick: { id: 'a', by: 'person', keep: true }
        },
        codexManagedAccounts: [codexAccount('a', homeA)],
        activeCodexManagedAccountId: 'a',
        activeCodexManagedAccountIdsByRuntime: {
          host: 'a',
          wsl: {},
          hostPick: { id: 'a', by: 'unknown-future' }
        }
      }
    })
    const store5 = createStore()
    expect(normalizeClaudeRuntimeSelection(store5.getSettings())).toEqual({
      host: 'a',
      wsl: {},
      hostPick: { id: 'a', by: 'person', keep: true }
    })
    expect(normalizeCodexRuntimeSelection(store5.getSettings())).toEqual({
      host: 'a',
      wsl: {}
    })
    expect(createClaudeService(store5).listAccounts().activeAccountIdsByRuntime).toEqual({
      host: 'a',
      wsl: {},
      hostPick: { id: 'a', by: 'person', keep: true }
    })
    expect(
      (await createCodexHarness(store5).service.listAccounts()).activeAccountIdsByRuntime
    ).toEqual({ host: 'a', wsl: {} })
  })
})
