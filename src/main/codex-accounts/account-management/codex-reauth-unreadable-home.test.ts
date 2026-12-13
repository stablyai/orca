import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { createSettings } from '../runtime-home/runtime-home-settings-test-fixtures'
import {
  createCodexAccountRecord,
  createCodexAuthJson,
  createManagedAuth,
  setupRuntimeHomeTest,
  teardownRuntimeHomeTest,
  testState
} from '../runtime-home/runtime-home-service-test-harness'
import { CodexAccountIdentity } from '../credentials/codex-account-identity'
import { CodexManagedHomePath } from '../managed-homes/codex-managed-home-path'
import { CodexManagedHomeLifecycle } from '../managed-homes/codex-managed-home-lifecycle'
import {
  ManagedCodexHomeTemporarilyUnavailableError,
  ManagedCodexHomeUnreadableForUserError,
  SystemCodexHomeReadError,
  UntrustedManagedCodexHomeError,
  type WindowsPermissionRetryOptions
} from '../managed-homes/host-codex-managed-home-ownership'
import { createReplacementHostManagedHome } from '../managed-homes/host-codex-managed-home-unreadable'
import { CodexAccountRegistration } from './codex-account-registration'

vi.mock(import('node:os'), async (importOriginal) => ({
  ...(await importOriginal()),
  homedir: () => testState.fakeHomeDir
}))

function createErrno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: simulated filesystem error`), { code })
}

function createHarness(
  initialSettings: GlobalSettings,
  permissionRetry?: WindowsPermissionRetryOptions
) {
  let settings = initialSettings
  const store = {
    getSettings: vi.fn(() => settings),
    updateSettings: vi.fn((updates: Partial<GlobalSettings>) => {
      settings = { ...settings, ...updates }
      return settings
    })
  }
  const managedHomePaths = new CodexManagedHomePath(undefined, permissionRetry)
  const managedHomes = new CodexManagedHomeLifecycle(managedHomePaths)
  const identity = new CodexAccountIdentity((path, accountId) =>
    managedHomePaths.assert(path, accountId)
  )
  const selection = {
    requireAccount: (accountId: string) => {
      const account = settings.codexManagedAccounts.find((entry) => entry.id === accountId)
      if (!account) {
        throw new Error('That Codex rate limit account no longer exists.')
      }
      return account
    },
    saveSettings: (patch: Partial<GlobalSettings>) => {
      store.updateSettings(patch)
    },
    snapshot: vi.fn(async () => ({
      accounts: settings.codexManagedAccounts.map((a) => ({
        id: a.id,
        email: a.email,
        displayName: settings.managedAccountDisplayNames?.codex?.[a.id],
        managedHomeRuntime: a.managedHomeRuntime,
        wslDistro: a.wslDistro,
        providerAccountId: a.providerAccountId,
        workspaceLabel: a.workspaceLabel,
        workspaceAccountId: a.workspaceAccountId,
        createdAt: a.createdAt,
        updatedAt: a.updatedAt,
        lastAuthenticatedAt: a.lastAuthenticatedAt
      })),
      activeAccountId: settings.activeCodexManagedAccountId,
      activeAccountIdsByRuntime: settings.activeCodexManagedAccountIdsByRuntime
    }))
  }
  const registration = new CodexAccountRegistration({
    store,
    rateLimits: {
      refreshForCodexAccountChange: vi.fn(async () => {})
    },
    runtimeHome: {
      clearLastWrittenAuthJson: vi.fn(),
      syncForCurrentSelection: vi.fn()
    },
    readIdentityFromHome: (path, accountId) => identity.readFromHome(path, accountId),
    selection,
    configMirror: {
      readForManagedHome: vi.fn(async () => null),
      assertOAuthAccountAddAllowed: vi.fn(),
      safeSyncIntoManagedHome: vi.fn(async () => {}),
      safeSyncToManagedHomes: vi.fn(async () => {})
    },
    managedHomePaths,
    managedHomes,
    login: async () => {}
  })
  return { store, managedHomePaths, registration }
}

describe('CodexAccountRegistration unreadable cross-user home recovery', () => {
  const chmodRestores: (() => void)[] = []

  beforeEach(() => {
    setupRuntimeHomeTest()
    installFakeAppEnvironment({ getPath: () => testState.userDataDir })
  })

  afterEach(() => {
    while (chmodRestores.length > 0) {
      chmodRestores.pop()?.()
    }
    vi.restoreAllMocks()
    teardownRuntimeHomeTest()
  })

  it('replaces an unreadable cross-user home without touching old files and rolls back non-recursively on cancel', async () => {
    const otherUserProfile = join(testState.fakeHomeDir, 'other-user-appdata')
    const oldHome = createManagedAuth(
      otherUserProfile,
      'account-a',
      createCodexAuthJson('old@example.test', 'acct-old', 'old')
    )
    const account = createCodexAccountRecord('account-a', 'old@example.test', 'acct-old', oldHome)
    const { store, managedHomePaths, registration } = createHarness(
      createSettings({
        codexManagedAccounts: [account],
        activeCodexManagedAccountId: 'account-a',
        activeCodexManagedAccountIdsByRuntime: { host: 'account-a', wsl: {} }
      }),
      { platform: 'win32', retries: 1, delayMs: 0, sleep: async () => {} }
    )
    const realAssert = managedHomePaths.assert.bind(managedHomePaths)
    vi.spyOn(managedHomePaths, 'assert').mockImplementation((candidate, expectedId) => {
      if (candidate === oldHome) {
        throw new ManagedCodexHomeTemporarilyUnavailableError(undefined, {
          cause: createErrno('EPERM')
        })
      }
      return realAssert(candidate, expectedId)
    })

    // Pre-existing sibling file under current user's account folder must survive a cancelled re-auth.
    const accountParent = join(testState.userDataDir, 'codex-accounts', 'account-a')
    mkdirSync(accountParent, { recursive: true })
    const siblingFile = join(accountParent, 'keep-me.txt')
    writeFileSync(siblingFile, 'preserve', 'utf-8')

    await expect(
      registration.reauthenticate('account-a', undefined, async () => {
        throw new Error('user cancelled')
      })
    ).rejects.toThrow('user cancelled')

    expect(existsSync(join(accountParent, 'home'))).toBe(false)
    expect(readFileSync(siblingFile, 'utf-8')).toBe('preserve')
    expect(existsSync(oldHome)).toBe(true)
    expect(store.getSettings().codexManagedAccounts[0].managedHomePath).toBe(oldHome)

    // Completing login persists the new home path under the current user while keeping account.id intact.
    const freshAuth = createCodexAuthJson('new@example.test', 'acct-new', 'new')
    await registration.reauthenticate('account-a', undefined, async (stagingHome) => {
      writeFileSync(join(stagingHome, 'auth.json'), freshAuth, 'utf-8')
    })

    const updated = store.getSettings().codexManagedAccounts[0]
    expect(updated.id).toBe('account-a')
    expect(updated.email).toBe('new@example.test')
    expect(updated.managedHomePath).toBe(realpathSync(join(accountParent, 'home')))
    expect(readFileSync(join(updated.managedHomePath, 'auth.json'), 'utf-8')).toBe(freshAuth)
    expect(existsSync(oldHome)).toBe(true)
  })

  it('refuses replacement on EBUSY, WSL accounts, same-slot ACL lock, and symlinked roots', async () => {
    const otherUserProfile = join(testState.fakeHomeDir, 'other-user-appdata')
    const oldHome = createManagedAuth(
      otherUserProfile,
      'account-a',
      createCodexAuthJson('old@example.test', 'acct-old', 'old')
    )
    const sameSlotHome = createManagedAuth(
      testState.userDataDir,
      'account-same',
      createCodexAuthJson('same@example.test', 'acct-same', 'same')
    )
    // Omit WSL distro metadata so Windows CI never invokes real runWslProcess while still hitting UNC isolation.
    const wslUncAccount = createCodexAccountRecord(
      'account-wsl',
      'wsl@example.test',
      'acct-wsl',
      '\\\\wsl$\\Ubuntu\\home\\u\\.local\\share\\orca\\codex-accounts\\account-wsl\\home'
    )
    const wslMetadataAccount = {
      ...createCodexAccountRecord('account-wsl-meta', 'wsl2@example.test', 'acct-wsl-2', oldHome),
      managedHomeRuntime: 'wsl' as const
    }
    const { managedHomePaths, registration } = createHarness(
      createSettings({
        codexManagedAccounts: [
          createCodexAccountRecord('account-a', 'old@example.test', 'acct-old', oldHome),
          createCodexAccountRecord('account-same', 'same@example.test', 'acct-same', sameSlotHome),
          wslUncAccount,
          wslMetadataAccount
        ]
      }),
      { platform: 'win32', retries: 1, delayMs: 0, sleep: async () => {} }
    )
    const login = vi.fn(async () => {})

    // 1) Cross-user EBUSY must stay temporarily locked and never invoke login or create a new home.
    const assertSpy = vi.spyOn(managedHomePaths, 'assert').mockImplementation(() => {
      throw new ManagedCodexHomeTemporarilyUnavailableError(undefined, {
        cause: createErrno('EBUSY')
      })
    })
    await expect(registration.reauthenticate('account-a', undefined, login)).rejects.toThrow(
      ManagedCodexHomeTemporarilyUnavailableError
    )
    expect(existsSync(join(testState.userDataDir, 'codex-accounts', 'account-a'))).toBe(false)

    // 2) WSL accounts (both UNC path and runtime metadata) never enter host replacement on permission denial.
    assertSpy.mockImplementation(() => {
      throw new ManagedCodexHomeUnreadableForUserError(undefined, { cause: createErrno('EACCES') })
    })
    await expect(registration.reauthenticate('account-wsl', undefined, login)).rejects.toThrow(
      ManagedCodexHomeUnreadableForUserError
    )
    await expect(registration.reauthenticate('account-wsl-meta', undefined, login)).rejects.toThrow(
      ManagedCodexHomeUnreadableForUserError
    )
    expect(existsSync(join(testState.userDataDir, 'codex-accounts', 'account-wsl'))).toBe(false)
    expect(existsSync(join(testState.userDataDir, 'codex-accounts', 'account-wsl-meta'))).toBe(
      false
    )

    // 3) System ~/.codex EPERM wrapped as SystemCodexHomeReadError never escalates into replacement.
    assertSpy.mockImplementation(() => {
      throw new ManagedCodexHomeTemporarilyUnavailableError(undefined, {
        cause: new SystemCodexHomeReadError(createErrno('EPERM'))
      })
    })
    await expect(registration.reauthenticate('account-a', undefined, login)).rejects.toThrow(
      ManagedCodexHomeTemporarilyUnavailableError
    )
    expect(existsSync(join(testState.userDataDir, 'codex-accounts', 'account-a'))).toBe(false)

    // 4) Same-slot ACL lock refuses in place without touching the locked directory.
    assertSpy.mockImplementation(() => {
      throw new ManagedCodexHomeUnreadableForUserError(undefined, { cause: createErrno('EACCES') })
    })
    await expect(registration.reauthenticate('account-same', undefined, login)).rejects.toThrow(
      ManagedCodexHomeUnreadableForUserError
    )
    expect(existsSync(sameSlotHome)).toBe(true)

    // 5) Replacement target lstat EBUSY stays temporarily locked instead of claiming permission denial.
    const ebusyError = await createReplacementHostManagedHome({
      accountId: 'account-a',
      persistedHomePath: oldHome,
      managedAccountsRoot: join(testState.userDataDir, 'codex-accounts'),
      systemCodexHomePath: join(testState.fakeHomeDir, '.codex'),
      originalError: createErrno('EACCES'),
      permissionRetry: { platform: 'win32', retries: 1, delayMs: 0, sleep: async () => {} },
      lstatPath: async () => {
        throw createErrno('EBUSY')
      },
      assertOwnedHome: (candidate, id) => managedHomePaths.assert(candidate, id)
    }).catch((error: unknown) => error)
    expect(ebusyError).toBeInstanceOf(ManagedCodexHomeTemporarilyUnavailableError)
    expect(ebusyError).not.toBeInstanceOf(ManagedCodexHomeUnreadableForUserError)
    expect(existsSync(join(testState.userDataDir, 'codex-accounts', 'account-a'))).toBe(false)

    // 6) Read-only assert never pre-creates codex-accounts when userData points into ~/.codex.
    assertSpy.mockRestore()
    const systemCodex = join(testState.fakeHomeDir, '.codex')
    mkdirSync(systemCodex, { recursive: true })
    const symlinkedUserData = join(testState.fakeHomeDir, 'symlinked-user-data')
    symlinkSync(systemCodex, symlinkedUserData, process.platform === 'win32' ? 'junction' : 'dir')
    installFakeAppEnvironment({ getPath: () => symlinkedUserData })
    expect(() => managedHomePaths.assert(oldHome, 'account-a')).toThrow(
      UntrustedManagedCodexHomeError
    )
    expect(existsSync(join(systemCodex, 'codex-accounts'))).toBe(false)

    // 7) Redirected managedAccountsRoot pointing to ~/.codex is rejected before any directory write.
    installFakeAppEnvironment({ getPath: () => testState.userDataDir })
    vi.spyOn(managedHomePaths, 'assert').mockImplementation(() => {
      throw new ManagedCodexHomeUnreadableForUserError(undefined, { cause: createErrno('EACCES') })
    })
    rmSync(join(testState.userDataDir, 'codex-accounts'), { recursive: true, force: true })
    symlinkSync(
      systemCodex,
      join(testState.userDataDir, 'codex-accounts'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    await expect(registration.reauthenticate('account-a', undefined, login)).rejects.toThrow(
      UntrustedManagedCodexHomeError
    )
    expect(existsSync(join(systemCodex, 'account-a'))).toBe(false)
    expect(login).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'recovers from a real POSIX chmod 000 cross-user profile home',
    async () => {
      const otherUserProfile = join(testState.fakeHomeDir, 'other-user-appdata')
      const oldHome = createManagedAuth(
        otherUserProfile,
        'account-posix',
        createCodexAuthJson('old@example.test', 'acct-old', 'old')
      )
      chmodSync(otherUserProfile, 0o000)
      chmodRestores.push(() => chmodSync(otherUserProfile, 0o700))

      const account = createCodexAccountRecord(
        'account-posix',
        'old@example.test',
        'acct-old',
        oldHome
      )
      const { store, registration } = createHarness(
        createSettings({
          codexManagedAccounts: [account],
          activeCodexManagedAccountId: 'account-posix',
          activeCodexManagedAccountIdsByRuntime: { host: 'account-posix', wsl: {} }
        })
      )
      const freshAuth = createCodexAuthJson('posix@example.test', 'acct-posix', 'posix')
      await registration.reauthenticate('account-posix', undefined, async (stagingHome) => {
        writeFileSync(join(stagingHome, 'auth.json'), freshAuth, 'utf-8')
      })

      const updated = store.getSettings().codexManagedAccounts[0]
      expect(updated.email).toBe('posix@example.test')
      expect(updated.managedHomePath).toBe(
        realpathSync(join(testState.userDataDir, 'codex-accounts', 'account-posix', 'home'))
      )
      chmodSync(otherUserProfile, 0o700)
      expect(existsSync(oldHome)).toBe(true)
    }
  )
})
