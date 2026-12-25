import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyRateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type {
  ClaudeManagedAccount,
  ClaudeManagedAccountRuntimeSelection,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { ClaudeAccountService } from '../../claude-accounts/service'
import { normalizeClaudeRuntimeSelection } from '../../claude-accounts/selection/runtime-selection'
import { CodexAccountService } from '../../codex-accounts/service'
import { normalizeCodexRuntimeSelection } from '../../codex-accounts/account-management/runtime-selection'
import { CodexRuntimeHomeService } from '../../codex-accounts/runtime-home-service'
import {
  createCodexAccountRecord,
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
vi.mock('../../macos-keychain/generic-password', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readKeychainPassword: async () => null
}))

const claudeAcct = (
  id: string,
  extra: Partial<ClaudeManagedAccount> = {}
): ClaudeManagedAccount => ({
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
})

const seedCodex = (id: string): [string, CodexManagedAccount] => {
  const home = createManagedAuth(
    testState.dir,
    id,
    createCodexAuthJson(`${id}@example.test`, `acct-${id}`, id)
  )
  return [
    home,
    {
      ...createCodexAccountRecord(id, `${id}@example.test`, `acct-${id}`, home),
      managedHomeRuntime: 'host',
      wslDistro: null
    }
  ]
}

function makeClaude(store: ReturnType<typeof createStore>, sync = vi.fn(async () => {})) {
  const personal = () => join(testState.dir, 'claude-personal')
  return new ClaudeAccountService(
    store,
    {
      evictInactiveClaudeCache: vi.fn(),
      refreshForClaudeAccountChange: vi.fn(async () => createEmptyRateLimitState())
    },
    {
      router: {
        accountHome: (id: string) => join(testState.dir, 'claude-homes', id),
        userConfigDir: personal,
        systemDefaultHome: personal,
        copiedLoginIntoSystemDefault: () => false,
        coveredBySystemDefault: () => true,
        userHome: homeState.homeDir,
        systemDefaultLoginAsync: async () => null
      },
      syncForCurrentSelection: sync,
      publishAll: vi.fn(async () => {}),
      prepareAccountFolder: vi.fn(),
      removeAccountFolder: vi.fn(async () => {}),
      getRuntimeConfigDir: personal
    }
  )
}

function makeCodex(store: ReturnType<typeof createStore>) {
  const rateLimits = {
    refreshForCodexAccountChange: vi.fn(async () => createEmptyRateLimitState()),
    evictInactiveCodexCache: vi.fn(),
    deleteAccountReadings: vi.fn()
  }
  const runtimeHome = new CodexRuntimeHomeService(store)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CodexAccountService only calls these three stubbed methods during selection/add/remove; RateLimitService is a class.
  const typedRateLimits = rateLimits as unknown as RateLimitService
  return { service: new CodexAccountService(store, typedRateLimits, runtimeHome), runtimeHome }
}

function seedProvider(provider: 'claude' | 'codex') {
  const isClaude = provider === 'claude'
  const [, acctA] = isClaude ? ['', null] : seedCodex('a')
  const [, acctB] = isClaude ? ['', null] : seedCodex('b')
  writeDataFile({
    schemaVersion: 1,
    settings: isClaude
      ? {
          claudeManagedAccounts: [
            claudeAcct('a'),
            claudeAcct('b'),
            claudeAcct('wsl-1', {
              managedAuthPath:
                '\\\\wsl$\\Ubuntu\\home\\u\\.local\\share\\orca\\claude-profiles\\wsl-1\\home',
              managedAuthRuntime: 'wsl',
              wslDistro: 'Ubuntu',
              wslLinuxAuthPath: '/home/u/.local/share/orca/claude-profiles/wsl-1/home'
            })
          ]
        }
      : {
          codexManagedAccounts: [
            acctA!,
            acctB!,
            {
              ...createCodexAccountRecord(
                'wsl-1',
                'wsl@example.test',
                'acct-wsl',
                '\\\\wsl$\\Ubuntu\\home\\u\\.orca-codex\\wsl-1'
              ),
              managedHomeRuntime: 'wsl',
              wslDistro: 'Ubuntu',
              wslLinuxHomePath: '/home/u/.orca-codex/wsl-1'
            }
          ]
        }
  })
  const store = createStore()
  const svc = isClaude ? makeClaude(store) : makeCodex(store).service
  return {
    read: () =>
      isClaude
        ? store.getSettings().activeClaudeManagedAccountIdsByRuntime
        : store.getSettings().activeCodexManagedAccountIdsByRuntime,
    select: (id: string | null) => svc.selectAccount(id),
    selectWsl: () => svc.selectAccountForTarget('wsl-1', { runtime: 'wsl', wslDistro: 'Ubuntu' }),
    selectAuto: async (id: string) => {
      await vi.waitFor(() => expect(svc.accountMutationIdle()).toBe(true))
      return svc.selectHostAccountIfIdle(id, () => {})
    },
    remove: (id: string) => svc.removeAccount(id),
    list: async () => svc.listAccounts(),
    setPrune: (sel: ClaudeManagedAccountRuntimeSelection, keepA: boolean) =>
      store.updateSettings(
        isClaude
          ? {
              claudeManagedAccounts: keepA ? [claudeAcct('a')] : [],
              activeClaudeManagedAccountId: sel.host,
              activeClaudeManagedAccountIdsByRuntime: sel
            }
          : {
              codexManagedAccounts: keepA ? [acctA!] : [],
              activeCodexManagedAccountId: sel.host,
              activeCodexManagedAccountIdsByRuntime: sel
            }
      )
  }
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

  it.each(['claude', 'codex'] as const)(
    '%s tracks person/automatic/re-pick, strips hostPick from replies, and updates on WSL/remove/prune',
    async (provider) => {
      const h = seedProvider(provider)

      const selected = await h.select('a')
      expect(h.read()).toEqual({ host: 'a', wsl: {}, hostPick: { id: 'a', by: 'person' } })
      expect(selected.activeAccountIdsByRuntime).toEqual({ host: 'a', wsl: {} })
      expect('hostPick' in (selected.activeAccountIdsByRuntime ?? {})).toBe(false)

      await h.selectAuto('b')
      expect(h.read()?.hostPick).toEqual({ id: 'b', by: 'automatic' })
      expect((await h.list()).activeAccountIdsByRuntime).toEqual({ host: 'b', wsl: {} })

      await h.select('b')
      expect(h.read()?.hostPick).toEqual({ id: 'b', by: 'person' })
      await h.select(null)
      expect(h.read()).toEqual({ host: null, wsl: {}, hostPick: { id: null, by: 'person' } })

      await h.select('a')
      await h.selectWsl()
      expect(h.read()).toEqual({
        host: 'a',
        wsl: { Ubuntu: 'wsl-1' },
        hostPick: { id: 'a', by: 'person' }
      })

      await h.remove('b')
      expect(h.read()?.hostPick).toEqual({ id: 'a', by: 'person' })
      await h.remove('a')
      expect(h.read()).toEqual({ host: null, wsl: { Ubuntu: 'wsl-1' } })

      h.setPrune(
        { host: 'a', wsl: { Ubuntu: 'gone' }, hostPick: { id: 'a', by: 'automatic' } },
        true
      )
      await h.list()
      expect(h.read()).toEqual({
        host: 'a',
        wsl: { Ubuntu: null },
        hostPick: { id: 'a', by: 'automatic' }
      })
      h.setPrune(
        { host: 'a', wsl: { Ubuntu: null }, hostPick: { id: 'a', by: 'automatic' } },
        false
      )
      await h.list()
      expect(h.read()).toEqual({ host: null, wsl: { Ubuntu: null } })
    }
  )

  it('restores both fields on Claude select and Codex add rollbacks, and drops hostPick on Codex repairs', async () => {
    const [homeA, acctA] = seedCodex('a')
    const [, acctB] = seedCodex('b')
    writeDataFile({
      schemaVersion: 1,
      settings: {
        claudeManagedAccounts: [claudeAcct('a'), claudeAcct('b')],
        codexManagedAccounts: [acctA, acctB]
      }
    })
    const store = createStore()
    const syncClaude = vi.fn(async () => {})
    const claude = makeClaude(store, syncClaude)
    const { service: codex, runtimeHome } = makeCodex(store)

    await claude.selectHostAccountIfIdle('b', () => {})
    syncClaude.mockRejectedValueOnce(new Error('sync failed'))
    await expect(claude.selectAccount('a')).rejects.toThrow('sync failed')
    expect(store.getSettings().activeClaudeManagedAccountIdsByRuntime).toEqual({
      host: 'b',
      wsl: {},
      hostPick: { id: 'b', by: 'automatic' }
    })

    const sourceHome = join(testState.dir, 'import-c')
    mkdirSync(sourceHome, { recursive: true })
    writeFileSync(
      join(sourceHome, 'auth.json'),
      createCodexAuthJson('c@example.test', 'acct-c', 'c')
    )
    await codex.selectHostAccountIfIdle('b', () => {})
    const syncSpy = vi.spyOn(runtimeHome, 'syncForCurrentSelection').mockImplementationOnce(() => {
      throw new Error('sync exploded')
    })
    await expect(codex.addAccountFromHome(sourceHome, { runtime: 'host' })).rejects.toThrow(
      'sync exploded'
    )
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime).toEqual({
      host: 'b',
      wsl: {},
      hostPick: { id: 'b', by: 'automatic' }
    })
    syncSpy.mockRestore()

    const added = await codex.addAccountFromHome(sourceHome, { runtime: 'host' })
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime?.hostPick).toEqual({
      id: added.activeAccountId,
      by: 'person'
    })

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await codex.selectAccount('a')
    rmSync(homeA, { recursive: true, force: true })
    runtimeHome.syncForCurrentSelection()
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime).toEqual({
      host: null,
      wsl: {}
    })

    store.updateSettings({
      activeCodexManagedAccountId: 'missing',
      activeCodexManagedAccountIdsByRuntime: {
        host: 'missing',
        wsl: {},
        hostPick: { id: 'missing', by: 'person' }
      }
    })
    runtimeHome.syncForCurrentSelection()
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime).toEqual({
      host: null,
      wsl: {}
    })
    warn.mockRestore()
  })

  it('reauthenticate sets person only when activating empty host, else preserves prior hostPick', async () => {
    const [, acctA] = seedCodex('a')
    const [, acctB] = seedCodex('b')
    writeDataFile({ schemaVersion: 1, settings: { codexManagedAccounts: [acctA, acctB] } })
    const store = createStore()
    const { service: codex } = makeCodex(store)
    const login = (stagingHome: string) => {
      writeFileSync(
        join(stagingHome, 'auth.json'),
        createCodexAuthJson('a@example.test', 'acct-a', 'a2')
      )
      return Promise.resolve()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spying on private runCodexLogin runs real registration without spawning the CLI.
    const codexWithLogin = codex as unknown as { runCodexLogin: (home: string) => Promise<void> }
    const loginSpy = vi.spyOn(codexWithLogin, 'runCodexLogin').mockImplementation(login)

    await codex.reauthenticateAccount('a', { activateIfSelectionWasEmpty: true })
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime?.hostPick).toEqual({
      id: 'a',
      by: 'person'
    })

    await vi.waitFor(() => expect(codex.accountMutationIdle()).toBe(true))
    await codex.selectHostAccountIfIdle('b', () => {})
    loginSpy.mockImplementationOnce((stagingHome: string) => {
      store.updateSettings({
        activeCodexManagedAccountId: null,
        activeCodexManagedAccountIdsByRuntime: { host: null, wsl: {} }
      })
      return login(stagingHome)
    })
    await codex.reauthenticateAccount('a')
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime).toEqual({
      host: 'b',
      wsl: {},
      hostPick: { id: 'b', by: 'automatic' }
    })
  })

  it('reloads hostPick from disk and ignores malformed or mismatched values', async () => {
    const [, acctB] = seedCodex('b')
    writeDataFile({
      schemaVersion: 1,
      settings: { claudeManagedAccounts: [claudeAcct('a')], codexManagedAccounts: [acctB] }
    })
    const store1 = createStore()
    await makeClaude(store1).selectAccount('a')
    await makeCodex(store1).service.selectHostAccountIfIdle('b', () => {})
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
      const raw = {
        activeClaudeManagedAccountId: 'a',
        activeClaudeManagedAccountIdsByRuntime: { host: 'a', wsl: {}, hostPick: badPick },
        activeCodexManagedAccountId: 'a',
        activeCodexManagedAccountIdsByRuntime: { host: 'a', wsl: {}, hostPick: badPick }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: intentionally feeds malformed persisted JSON into the runtime-selection normalizers.
      const settings = raw as unknown as Partial<GlobalSettings>
      expect(normalizeClaudeRuntimeSelection(settings)).toEqual({ host: 'a', wsl: {} })
      expect(normalizeCodexRuntimeSelection(settings)).toEqual({ host: 'a', wsl: {} })
    }
  })
})
