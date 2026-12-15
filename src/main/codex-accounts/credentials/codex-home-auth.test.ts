import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { Store } from '../../persistence/loading-store/store'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { createSettings } from '../runtime-home/runtime-home-settings-test-fixtures'
import {
  createCodexAuthJson,
  createStore,
  getSystemCodexHomePath,
  setupRuntimeHomeTest,
  teardownRuntimeHomeTest,
  testState
} from '../runtime-home/runtime-home-service-test-harness'
import { codexKeyringEntry, codexKeyringUser } from './codex-linux-keyring'
import { readCodexHomeAuth } from './codex-home-auth'

vi.mock(import('node:os'), async (importOriginal) => ({
  ...(await importOriginal()),
  homedir: () => testState.fakeHomeDir
}))

const entries = new Map<string, string>()
let locked = false
vi.mock(import('./codex-linux-keyring'), async (importOriginal) => ({
  ...(await importOriginal()),
  async codexKeyringEntry(user, operation) {
    if (locked) {
      throw new Error('Locked test keyring')
    }
    if (operation === 'delete') {
      entries.delete(user)
    } else if (operation !== 'read') {
      entries.set(user, operation.write)
    }
    return entries.get(user) ?? null
  }
}))

let login: (home: string) => Promise<void>
vi.mock(import('../login/codex-login-session'), () => ({
  runCodexLoginSession: (home: string) => login(home)
}))

beforeEach(() => {
  setupRuntimeHomeTest()
  installFakeAppEnvironment({ getPath: () => testState.userDataDir })
  entries.clear()
  locked = false
  writeFileSync(
    join(getSystemCodexHomePath(), 'config.toml'),
    'cli_auth_credentials_store = "keyring"\n'
  )
})
afterEach(teardownRuntimeHomeTest)

async function signIn(home: string, name: string): Promise<void> {
  await codexKeyringEntry(codexKeyringUser(home), {
    write: createCodexAuthJson(`${name}@example.test`, name, 'test-refresh')
  })
}

it.runIf(process.platform === 'linux')(
  'keeps system, managed and staged logins isolated across reauthentication and restart',
  async () => {
    const { CodexRuntimeHomeService } = await import('../runtime-home-service')
    const { CodexAccountService } = await import('../service')
    const { hasCodexSubscription } = await import('../../providers/accounts/next-account-sign-in')
    const { probeCodexAuthPresence } =
      await import('../../rate-limits/providers/codex/codex-auth-presence')
    const settingsStore = {
      ...createStore(createSettings({ realHomeRoutable: true })),
      getCodexResetCreditAttemptLedger: () => ({ attempts: [] })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the store implements only the settings and ledger methods used here.
    const store = settingsStore as unknown as Store
    const usage = {
      refreshForCodexAccountChange: async () => {},
      evictInactiveCodexCache: () => {}
    }
    const start = () =>
      new CodexAccountService(
        store,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no usage request should leave this test.
        usage as unknown as RateLimitService,
        new CodexRuntimeHomeService(store)
      )
    await signIn(getSystemCodexHomePath(), 'system')
    const service = start()
    login = (home) => signIn(home, 'first')
    const added = await service.addAccount()
    const [account] = store.getSettings().codexManagedAccounts
    const home = account.managedHomePath
    expect(added.systemDefault?.email).toBe('system@example.test')
    expect(added.activeAccountId).toBe(account.id)
    expect(await hasCodexSubscription(account)).toBe(true)
    expect(await probeCodexAuthPresence(home)).toBe('present')
    const { waitForManagedCodexAuthReady } = await import('./managed-codex-auth-readiness')
    expect(
      await waitForManagedCodexAuthReady({
        codexHomePath: home,
        settings: store.getSettings(),
        target: { runtime: 'host' }
      })
    ).toBe(true)

    let staged = ''
    login = async (path) => {
      staged = codexKeyringUser(path)
      await signIn(path, 'cancelled')
      throw new Error('cancelled')
    }
    await expect(service.reauthenticateAccount(account.id)).rejects.toThrow('cancelled')
    expect(await codexKeyringEntry(staged, 'read')).toBeNull()
    login = async (path) => {
      await codexKeyringEntry(codexKeyringUser(path), { write: '{}' })
    }
    await expect(service.reauthenticateAccount(account.id)).rejects.toThrow()
    expect(await hasCodexSubscription(account)).toBe(true)

    login = (path) => signIn(path, 'second')
    await service.reauthenticateAccount(account.id)
    expect(await codexKeyringEntry(staged, 'read')).toBeNull()
    expect(existsSync(join(home, 'auth.json'))).toBe(false)
    const restarted = start()
    const state = await restarted.listAccounts()
    expect(state.accounts[0].email).toBe('second@example.test')
    expect(state.systemDefault?.email).toBe('system@example.test')
    expect(restarted.runtimeHomeService.prepareForCodexLaunch()).toBe(home)
    expect((await restarted.runtimeHomeService.prepareForRateLimitFetch()).kind).toBe('ready')
    writeFileSync(
      join(getSystemCodexHomePath(), 'config.toml'),
      'cli_auth_credentials_store = "auto"'
    )
    writeFileSync(join(home, 'auth.json'), 'obsolete')
    login = async (path) => {
      writeFileSync(
        join(path, 'auth.json'),
        createCodexAuthJson('third@example.test', 'third', 'fixture')
      )
    }
    await restarted.reauthenticateAccount(account.id)
    expect((await restarted.listAccounts()).accounts[0].email).toBe('third@example.test')
    expect(existsSync(join(home, 'auth.json'))).toBe(false)
    await restarted.selectAccount(null)
    expect(restarted.runtimeHomeService.prepareForCodexLaunch()).toBeNull()
    expect(
      await restarted.runtimeHomeService.prepareForCodexLaunchAsync(undefined, { CODEX_HOME: home })
    ).toBe(getSystemCodexHomePath())
    const managed = codexKeyringUser(home)
    await restarted.removeAccount(account.id)
    expect(await codexKeyringEntry(managed, 'read')).toBeNull()
    expect((await restarted.listAccounts()).systemDefault?.email).toBe('system@example.test')

    writeFileSync(
      join(getSystemCodexHomePath(), 'config.toml'),
      'cli_auth_credentials_store = "file"'
    )
    const original = createCodexAuthJson('file@example.test', 'file', 'fixture')
    login = async (path) => {
      writeFileSync(join(path, 'auth.json'), original)
    }
    await restarted.addAccount()
    const [fileAccount] = store.getSettings().codexManagedAccounts
    login = async (path) => {
      writeFileSync(join(path, 'auth.json'), '{}')
    }
    await expect(restarted.reauthenticateAccount(fileAccount.id)).rejects.toThrow()
    expect(readFileSync(join(fileAccount.managedHomePath, 'auth.json'), 'utf8')).toBe(original)
  }
)

it.runIf(process.platform === 'linux')(
  'uses a fallback file only when the configured store permits it',
  async () => {
    const home = getSystemCodexHomePath()
    const { probeCodexAuthPresence } =
      await import('../../rate-limits/providers/codex/codex-auth-presence')
    const { readCodexBackendTokens } =
      await import('../../rate-limits/providers/codex/codex-backend-auth')
    const quotaIdentity = async () =>
      (await readCodexBackendTokens({ codexHomePath: home }, new AbortController().signal))
        ?.accountId
    writeFileSync(
      join(home, 'auth.json'),
      createCodexAuthJson('old@example.test', 'old', 'fixture')
    )
    writeFileSync(join(home, 'config.toml'), 'cli_auth_credentials_store = "file"')
    expect(await quotaIdentity()).toBe('old')
    writeFileSync(join(home, 'config.toml'), 'cli_auth_credentials_store = "keyring"')
    await expect(readCodexHomeAuth(home)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await probeCodexAuthPresence(home)).toBe('absent')
    writeFileSync(join(home, 'config.toml'), 'cli_auth_credentials_store = "auto"')
    expect(await quotaIdentity()).toBe('old')
    await signIn(home, 'current')
    const alias = join(testState.fakeHomeDir, 'alias')
    symlinkSync(home, alias, 'dir')
    expect((await readCodexHomeAuth(alias)).source).toBe('keyring')
    expect(await quotaIdentity()).toBe('current')
    locked = true
    await expect(readCodexHomeAuth(home)).rejects.toThrow('Locked test keyring')
    expect(await probeCodexAuthPresence(home)).toBe('unavailable')
    writeFileSync(join(home, 'config.toml'), 'cli_auth_credentials_store = "file"')
    expect(await quotaIdentity()).toBe('old')
    writeFileSync(join(home, 'config.toml'), '[profile]\ncli_auth_credentials_store = "keyring"')
    expect((await readCodexHomeAuth(home)).source).toBe('file')
  }
)
