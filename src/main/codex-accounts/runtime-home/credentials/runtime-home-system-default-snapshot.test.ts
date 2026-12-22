import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import type { Store } from '../../../persistence/loading-store/store'
import { codexHomeStateFile } from '../../../codex/configuration/homes/codex-home-state'
import { createSettings } from '../runtime-home-settings-test-fixtures'
import {
  createCodexAccountRecord,
  createCodexAuthJson,
  createManagedAuth,
  createStore,
  getRuntimeCodexAuthPath,
  getRuntimeCodexHomePath,
  getSharedRuntimeAuthProvenancePath,
  getSystemCodexAuthPath,
  getSystemCodexHomePath,
  setupRuntimeHomeTest,
  teardownRuntimeHomeTest,
  testState
} from '../runtime-home-service-test-harness'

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

// CodexRuntimeHomeService takes the Store class; the harness double implements only what it reads.
function asStore(store: ReturnType<typeof createStore>): Store {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime-home service reads only getSettings and updateSettings, which the double implements; Store is a class, so a structural double cannot satisfy it without the cast.
  return store as unknown as Store
}

describe('CodexRuntimeHomeService', () => {
  beforeEach(() => {
    setupRuntimeHomeTest()
  })

  afterEach(() => {
    teardownRuntimeHomeTest()
  })

  it('refuses to read runtime auth back into a duplicate account while a home is unreadable', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) {
      return
    }
    const runtimeAuthPath = getRuntimeCodexAuthPath()
    writeFileSync(
      getSystemCodexAuthPath(),
      createCodexAuthJson('system@example.com', 'acct-system', 'system'),
      'utf-8'
    )
    const authX = createCodexAuthJson('x@example.com', 'acct-x', 'x', 1)
    const authXRefreshed = createCodexAuthJson('x@example.com', 'acct-x', 'x-refreshed', 2)
    const homeX1 = createManagedAuth(testState.userDataDir, 'account-x1', authX)
    const homeX2 = createManagedAuth(testState.userDataDir, 'account-x2', authX)
    const homeB = createManagedAuth(
      testState.userDataDir,
      'account-b',
      createCodexAuthJson('b@example.com', 'acct-b', 'b')
    )
    mkdirSync(getRuntimeCodexHomePath(), { recursive: true })
    writeFileSync(runtimeAuthPath, authXRefreshed, 'utf-8')
    writeFileSync(
      getSharedRuntimeAuthProvenancePath(),
      `${JSON.stringify({ owner: 'managed', accountId: 'account-x1' })}\n`,
      'utf-8'
    )
    chmodSync(join(homeX1, 'auth.json'), 0o000)
    rmSync(join(homeB, 'auth.json'), { force: true })
    const store = createStore(
      createSettings({
        codexManagedAccounts: [
          createCodexAccountRecord('account-x1', 'x@example.com', 'acct-x', homeX1),
          createCodexAccountRecord('account-x2', 'x@example.com', 'acct-x', homeX2),
          createCodexAccountRecord('account-b', 'b@example.com', 'acct-b', homeB)
        ],
        activeCodexManagedAccountId: 'account-b',
        activeCodexManagedAccountIdsByRuntime: { host: 'account-b', wsl: {} }
      })
    )
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    new CodexRuntimeHomeService(asStore(store))

    expect(readFileSync(join(homeX2, 'auth.json'), 'utf-8')).toBe(authX)
  })

  it('removes runtime auth when deselecting with a missing system-default snapshot', async () => {
    const runtimeAuthPath = getRuntimeCodexAuthPath()
    const managedAuth = createCodexAuthJson('user@example.com', 'acct-1', 'managed')
    writeFileSync(runtimeAuthPath, managedAuth, 'utf-8')
    const managedHomePath = createManagedAuth(testState.userDataDir, 'account-1', managedAuth)
    const settings = createSettings({
      codexManagedAccounts: [
        createCodexAccountRecord('account-1', 'user@example.com', 'acct-1', managedHomePath)
      ],
      activeCodexManagedAccountId: 'account-1'
    })
    const store = createStore(settings)

    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const service = new CodexRuntimeHomeService(asStore(store))

    settings.activeCodexManagedAccountId = null
    service.syncForCurrentSelection()

    expect(existsSync(runtimeAuthPath)).toBe(false)
  })

  it('never restores the previous home’s credentials into an empty custom home', async () => {
    const store = asStore(createStore(createSettings()))
    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const auth = createCodexAuthJson('first@example.com', 'acct-1', 'first')
    writeFileSync(getSystemCodexAuthPath(), auth)
    writeFileSync(join(getSystemCodexHomePath(), 'config.toml'), 'approval_policy = "never"\n')
    const service = new CodexRuntimeHomeService(store)
    const first = await service.prepareForCodexLaunch()
    expect(readFileSync(getRuntimeCodexAuthPath(), 'utf8')).toBe(auth)
    const config = join(getRuntimeCodexHomePath(), 'config.toml')
    writeFileSync(config, 'approval_policy = "on-request"\n')
    const second = join(testState.fakeHomeDir, 'second')
    const env = { CODEX_HOME: second }
    await expect(service.prepareForCodexLaunch(undefined, env)).rejects.toThrow(/CODEX_HOME/)
    expect(() => service.resolveHostCodexHomePathForLaunchReadOnly(env)).toThrow(/CODEX_HOME/)
    expect(() => service.resolveHostCodexHomePathForLaunchReadOnlyNonBlocking(env)).toThrow(
      /CODEX_HOME/
    )

    process.env.CODEX_HOME = second
    mkdirSync(second)
    const next = await new CodexRuntimeHomeService(store).prepareForCodexLaunch()
    expect(next).toBe(getRuntimeCodexHomePath())
    expect(next).not.toBe(first)
    expect(existsSync(getRuntimeCodexAuthPath())).toBe(false)
    const nextConfig = join(getRuntimeCodexHomePath(), 'config.toml')
    if (existsSync(nextConfig)) {
      expect(readFileSync(nextConfig, 'utf8')).not.toContain('approval_policy')
    }
    expect(readFileSync(config, 'utf8')).toBe('approval_policy = "on-request"\n')
  })

  it('blocks a managed launch while edits belong to another home and refreshes owned instructions on switch', async () => {
    const home = createManagedAuth(
      testState.userDataDir,
      'a',
      createCodexAuthJson('a@example.com', 'a', 'token')
    )
    const store = asStore(
      createStore(
        createSettings({
          codexManagedAccounts: [createCodexAccountRecord('a', 'a@example.com', 'a', home)],
          activeCodexManagedAccountId: 'a',
          activeCodexManagedAccountIdsByRuntime: { host: 'a', wsl: {} }
        })
      )
    )
    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const service = new CodexRuntimeHomeService(store)
    const first = getSystemCodexHomePath()
    const second = join(testState.fakeHomeDir, 'second')
    mkdirSync(second)
    mkdirSync(join(home, '.orca-resource-copies', 'AGENTS.md.json'), { recursive: true })
    writeFileSync(join(first, 'AGENTS.md'), 'first')
    writeFileSync(join(second, 'AGENTS.md'), 'second')
    writeFileSync(join(first, 'config.toml'), 'approval_policy = "on-request"\n')
    expect(await service.prepareForCodexLaunch()).toBe(home)
    expect(readFileSync(join(home, 'AGENTS.md'), 'utf8')).toBe('first')
    if (lstatSync(join(home, 'AGENTS.md')).isSymbolicLink()) {
      // Simulate an installation that predates per-link markers.
      rmSync(join(home, '.orca-resource-copies', 'AGENTS.md.json'))
    }
    writeFileSync(join(home, 'config.toml'), 'approval_policy = "never"\n')
    process.env.CODEX_HOME = second
    await expect(service.prepareForCodexLaunch()).rejects.toThrow(/CODEX_HOME/)
    expect(readFileSync(join(home, 'AGENTS.md'), 'utf8')).toBe('first')
    expect(readFileSync(join(home, 'config.toml'), 'utf8')).toContain('"never"')
    process.env.CODEX_HOME = first
    await service.prepareForCodexLaunch()
    process.env.CODEX_HOME = second
    expect(await service.prepareForCodexLaunch()).toBe(home)
    expect(readFileSync(join(home, 'AGENTS.md'), 'utf8')).toBe('second')
    expect(readFileSync(join(home, 'config.toml'), 'utf8')).not.toContain('"never"')
    rmSync(join(first, 'AGENTS.md'))
    process.env.CODEX_HOME = first
    await service.prepareForCodexLaunch()
    expect(existsSync(join(home, 'AGENTS.md'))).toBe(false)
    writeFileSync(join(home, 'AGENTS.md'), 'private')
    process.env.CODEX_HOME = second
    await service.prepareForCodexLaunch()
    expect(readFileSync(join(home, 'AGENTS.md'), 'utf8')).toBe('private')
  })

  it('refuses a private-history launch until an unrecorded previous store is detached', async () => {
    const home = createManagedAuth(
      testState.userDataDir,
      'history-account',
      createCodexAuthJson('history@example.com', 'history', 'token')
    )
    const first = getSystemCodexHomePath()
    process.env.CODEX_HOME = first
    const store = createStore(
      createSettings({
        codexShareHistoryAcrossAccounts: true,
        codexManagedAccounts: [
          createCodexAccountRecord('history-account', 'history@example.com', 'history', home)
        ],
        activeCodexManagedAccountId: 'history-account',
        activeCodexManagedAccountIdsByRuntime: { host: 'history-account', wsl: {} }
      })
    )
    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const service = new CodexRuntimeHomeService(asStore(store))
    await service.prepareAccountHistory(home, { forLaunch: true })
    rmSync(join(home, '.orca-history-cleanup.json'))
    store.updateSettings({ codexShareHistoryAcrossAccounts: false })
    process.env.CODEX_HOME = join(testState.fakeHomeDir, 'next-store')
    await expect(service.prepareForCodexLaunch()).rejects.toThrow('private history')
    await expect(service.prepareForCodexLaunchAsync()).rejects.toThrow('private history')
    await expect(service.prepareAccountHistoryForPinnedHome(home)).rejects.toThrow(
      'private history'
    )
    expect(lstatSync(join(home, 'sessions')).isSymbolicLink()).toBe(true)
    process.env.CODEX_HOME = first
    expect(await service.prepareForCodexLaunchAsync()).toBe(home)
    expect(lstatSync(join(home, 'sessions')).isSymbolicLink()).toBe(false)
    expect(lstatSync(join(home, 'archived_sessions')).isSymbolicLink()).toBe(false)
    await expect(service.prepareAccountHistoryForPinnedHome(home)).resolves.toBeUndefined()
  })

  it('keeps a runtime logout with its home when two homes have identical logins', async () => {
    const store = asStore(createStore(createSettings()))
    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const auth = createCodexAuthJson('same@example.com', 'acct-1', 'same')
    writeFileSync(getSystemCodexAuthPath(), auth)
    const service = new CodexRuntimeHomeService(store)
    rmSync(getRuntimeCodexAuthPath())
    service.syncForCurrentSelection()
    const second = join(testState.fakeHomeDir, 'second')
    mkdirSync(second)
    writeFileSync(join(second, 'auth.json'), auth)
    process.env.CODEX_HOME = second
    service.syncForCurrentSelection()
    expect(readFileSync(getRuntimeCodexAuthPath(), 'utf8')).toBe(auth)
    process.env.CODEX_HOME = getSystemCodexHomePath()
    service.syncForCurrentSelection()
    expect(existsSync(getRuntimeCodexAuthPath())).toBe(false)
  })

  it('repairs a corrupt system-default snapshot from the current system home on deselect', async () => {
    const runtimeAuthPath = getRuntimeCodexAuthPath()
    writeFileSync(getSystemCodexAuthPath(), '{"account":"system"}\n', 'utf-8')
    const managedAuth = createCodexAuthJson('user@example.com', 'acct-1', 'managed')
    const managedHomePath = createManagedAuth(testState.userDataDir, 'account-1', managedAuth)
    const settings = createSettings({
      codexManagedAccounts: [
        createCodexAccountRecord('account-1', 'user@example.com', 'acct-1', managedHomePath)
      ],
      activeCodexManagedAccountId: null
    })
    const store = createStore(settings)

    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const service = new CodexRuntimeHomeService(asStore(store))
    settings.activeCodexManagedAccountId = 'account-1'
    service.syncForCurrentSelection()

    const snapshotPath = join(
      testState.userDataDir,
      'codex-runtime-home',
      codexHomeStateFile(getSystemCodexHomePath(), 'system-default-auth')
    )
    writeFileSync(snapshotPath, '{not valid json', 'utf-8')
    settings.activeCodexManagedAccountId = null
    service.syncForCurrentSelection()

    expect(readFileSync(runtimeAuthPath, 'utf-8')).toBe('{"account":"system"}\n')
    expect(existsSync(snapshotPath)).toBe(true)
    expect(JSON.parse(readFileSync(snapshotPath, 'utf-8'))).toEqual({
      authJson: '{"account":"system"}\n'
    })
  })

  it('clears an unknown active account id and removes untrusted runtime auth', async () => {
    const runtimeAuthPath = getRuntimeCodexAuthPath()
    writeFileSync(runtimeAuthPath, '{"account":"stale-managed"}\n', 'utf-8')
    const settings = createSettings({
      activeCodexManagedAccountId: 'missing-account'
    })
    const store = createStore(settings)

    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    new CodexRuntimeHomeService(asStore(store))

    expect(store.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ activeCodexManagedAccountId: null })
    )
    expect(existsSync(runtimeAuthPath)).toBe(false)
  })

  it('reads back verified same-account refreshes on first sync after restart', async () => {
    const runtimeAuthPath = getRuntimeCodexAuthPath()
    const originalAuth = createCodexAuthJson('user@example.com', 'acct-1', 'original', 1_000)
    const refreshedAuth = createCodexAuthJson('user@example.com', 'acct-1', 'refreshed', 2_000)
    writeFileSync(runtimeAuthPath, refreshedAuth, 'utf-8')
    const managedHomePath = createManagedAuth(testState.userDataDir, 'account-1', originalAuth)
    const managedAuthPath = join(managedHomePath, 'auth.json')
    const store = createStore(
      createSettings({
        codexManagedAccounts: [
          {
            id: 'account-1',
            email: 'user@example.com',
            managedHomePath,
            providerAccountId: 'acct-1',
            workspaceLabel: null,
            workspaceAccountId: 'acct-1',
            createdAt: 1,
            updatedAt: 1,
            lastAuthenticatedAt: 1
          }
        ],
        activeCodexManagedAccountId: 'account-1'
      })
    )

    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    new CodexRuntimeHomeService(asStore(store))

    expect(readFileSync(managedAuthPath, 'utf-8')).toBe(refreshedAuth)
    expect(readFileSync(runtimeAuthPath, 'utf-8')).toBe(refreshedAuth)
  })

  it('restores system default when stale Codex credentials are rejected on deselect', async () => {
    const runtimeAuthPath = getRuntimeCodexAuthPath()
    writeFileSync(getSystemCodexAuthPath(), '{"account":"system-old"}\n', 'utf-8')
    const selectedAuth = createCodexAuthJson('selected@example.com', 'acct-selected', 'selected')
    const staleLivePtyAuth = createCodexAuthJson('stale@example.com', 'acct-stale', 'stale')
    const managedHomePath = createManagedAuth(testState.userDataDir, 'account-1', selectedAuth)
    const managedAuthPath = join(managedHomePath, 'auth.json')
    const settings = createSettings({
      codexManagedAccounts: [
        {
          id: 'account-1',
          email: 'selected@example.com',
          managedHomePath,
          providerAccountId: 'acct-selected',
          workspaceLabel: null,
          workspaceAccountId: 'acct-selected',
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      ]
    })
    const store = createStore(settings)

    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const service = new CodexRuntimeHomeService(asStore(store))

    settings.activeCodexManagedAccountId = 'account-1'
    service.syncForCurrentSelection()

    writeFileSync(runtimeAuthPath, staleLivePtyAuth, 'utf-8')
    settings.activeCodexManagedAccountId = null
    service.syncForCurrentSelection()

    expect(readFileSync(managedAuthPath, 'utf-8')).toBe(selectedAuth)
    expect(readFileSync(runtimeAuthPath, 'utf-8')).toBe('{"account":"system-old"}\n')
  })

  it('keeps external Codex logout when deselecting managed account', async () => {
    const runtimeAuthPath = getRuntimeCodexAuthPath()
    writeFileSync(runtimeAuthPath, '{"account":"system-old"}\n', 'utf-8')
    const managedHomePath = createManagedAuth(
      testState.userDataDir,
      'account-1',
      '{"account":"managed"}\n'
    )
    const settings = createSettings({
      codexManagedAccounts: [
        {
          id: 'account-1',
          email: 'user@example.com',
          managedHomePath,
          providerAccountId: null,
          workspaceLabel: null,
          workspaceAccountId: null,
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      ],
      activeCodexManagedAccountId: 'account-1'
    })
    const store = createStore(settings)

    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const service = new CodexRuntimeHomeService(asStore(store))

    rmSync(runtimeAuthPath, { force: true })
    settings.activeCodexManagedAccountId = null
    service.syncForCurrentSelection()

    expect(existsSync(runtimeAuthPath)).toBe(false)
  })

  it('captures a fresh system-default snapshot when re-entering managed mode', async () => {
    const runtimeAuthPath = getRuntimeCodexAuthPath()
    writeFileSync(getSystemCodexAuthPath(), '{"account":"system-1"}\n', 'utf-8')
    const managedHomePath = createManagedAuth(
      testState.userDataDir,
      'account-1',
      '{"account":"managed"}\n'
    )
    const settings = createSettings({
      codexManagedAccounts: [
        {
          id: 'account-1',
          email: 'user@example.com',
          managedHomePath,
          providerAccountId: null,
          workspaceLabel: null,
          workspaceAccountId: null,
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      ],
      activeCodexManagedAccountId: 'account-1'
    })
    const store = createStore(settings)

    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const service = new CodexRuntimeHomeService(asStore(store))

    settings.activeCodexManagedAccountId = null
    service.syncForCurrentSelection()
    writeFileSync(getSystemCodexAuthPath(), '{"account":"system-2"}\n', 'utf-8')

    settings.activeCodexManagedAccountId = 'account-1'
    service.syncForCurrentSelection()
    settings.activeCodexManagedAccountId = null
    service.syncForCurrentSelection()

    expect(readFileSync(runtimeAuthPath, 'utf-8')).toBe('{"account":"system-2"}\n')
  })
})
