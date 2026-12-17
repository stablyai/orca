import { existsSync, mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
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
import { readCodexBackendTokens } from '../../rate-limits/providers/codex/codex-backend-auth'
import { codexKeyringEntry, codexKeyringUser } from './codex-linux-keyring'
import { codexStoreSetting, type LoginStore } from './codex-home-auth'
import { sanitizeRendererSettingsUpdate } from '../../ipc/settings/renderer-settings-update'

vi.mock(import('node:os'), async (importOriginal) => ({
  ...(await importOriginal()),
  homedir: () => testState.fakeHomeDir
}))

const entries = new Map<string, string>()
let locked = false
let noBus = false
let failWrite = ''
vi.mock(import('./codex-linux-keyring'), async (importOriginal) => {
  const original = await importOriginal()
  return {
    ...original,
    async codexKeyringEntry(home, operation) {
      if (noBus) {
        throw new original.NoSecretService()
      }
      if (locked) {
        throw new Error('Locked')
      }
      if (typeof operation === 'object') {
        if (failWrite === home) {
          throw new Error('Write failed')
        }
        entries.set(home, operation.write)
      }
      if (operation === 'delete') {
        entries.delete(home)
      }
      return operation === 'read' ? (entries.get(home) ?? null) : null
    }
  }
})

let login: (home: string, store?: LoginStore) => Promise<void>
vi.mock(import('../login/codex-login-session'), () => ({
  runCodexLoginSession: (home, options) => login(home, options.credentialStore)
}))

function setStore(home: string, store: string) {
  writeFileSync(
    join(home, 'config.toml'),
    `'cli_auth_credentials_store' = "${store}" # preference\n`
  )
}

function signIn(name: string) {
  return async (home: string, store?: LoginStore) => {
    // Codex requires three nonempty JWT segments even for a local status check.
    const write = createCodexAuthJson(`${name}@example.test`, name, 'fixture').replace(
      '."',
      '.Zml4dHVyZQ"'
    )
    if (store === 'keyring') {
      await codexKeyringEntry(home, { write })
    } else {
      writeFileSync(join(home, 'auth.json'), write)
    }
  }
}

beforeEach(() => {
  setupRuntimeHomeTest()
  installFakeAppEnvironment({ getPath: () => testState.userDataDir })
  entries.clear()
  locked = noBus = false
  failWrite = ''
  login = signIn('original')
  setStore(getSystemCodexHomePath(), 'keyring')
})
afterEach(teardownRuntimeHomeTest)

async function harness() {
  const { CodexRuntimeHomeService } = await import('../runtime-home-service')
  const { CodexAccountService } = await import('../service')
  const { probeCodexAuthPresence } =
    await import('../../rate-limits/providers/codex/codex-auth-presence')
  const { waitForManagedCodexAuthReady } = await import('./managed-codex-auth-readiness')
  let ledger: ReturnType<Store['getCodexResetCreditAttemptLedger']> = { version: 1, attempts: [] }
  const settingsStore = {
    ...createStore(
      createSettings({ realHomeRoutable: true, codexShareHistoryAcrossAccounts: false })
    ),
    getCodexResetCreditAttemptLedger: () => ledger,
    async replaceCodexResetCreditAttemptLedgerAndFlush(next: typeof ledger) {
      ledger = next
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only settings and reset ledger operations run here.
  const store = settingsStore as unknown as Store
  const usage = {
    getState: async () => ({
      codexTarget: { runtime: 'host', wslDistro: null },
      codex: {
        provider: 'codex',
        session: null,
        weekly: null,
        updatedAt: 1,
        rateLimitResetCredits: { availableCount: 1 }
      }
    }),
    refreshForCodexAccountChange: async () => {},
    evictInactiveCodexCache: () => {}
  }
  const start = () =>
    new CodexAccountService(
      store,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The credential check must precede any provider call.
      usage as unknown as RateLimitService,
      new CodexRuntimeHomeService(store)
    )
  const service = start()
  const add = async () => {
    await service.addAccount()
    const [account] = store.getSettings().codexManagedAccounts
    const home = account.managedHomePath
    const route = await service.runtimeHomeService.prepareForRateLimitFetch()
    if (route.kind !== 'ready' || route.readingAccount?.accountId !== account.id) {
      throw new Error('Expected account route')
    }
    return {
      home,
      account,
      presence: () => probeCodexAuthPresence(home, { managedAccountId: account.id }),
      quota: async () =>
        (await readCodexBackendTokens(route, new AbortController().signal))?.accountId,
      ready: () =>
        waitForManagedCodexAuthReady({
          codexHomePath: home,
          settings: store.getSettings(),
          target: { runtime: 'host' }
        })
    }
  }
  return { start, service, store, add }
}

const linux = it.runIf(process.platform === 'linux')
linux('uses the Codex canonical home key', () => {
  expect(codexKeyringUser('/example/codex')).toBe('cli|755dfc14842bc20e')
})

linux('pins auto to the keyring across launch, quota, restart and removal', async () => {
  setStore(getSystemCodexHomePath(), 'auto')
  const { start, add } = await harness()
  const { home, account, presence, ready, quota } = await add()
  expect(await codexStoreSetting(home)).toBe('keyring')
  expect(existsSync(join(home, 'auth.json'))).toBe(false)
  expect(await ready()).toBe(true)
  expect(await presence()).toBe('present')
  expect(await quota()).toBe('original')
  const restarted = start()
  await restarted.selectAccount(null)
  await restarted.selectAccount(account.id)
  expect((await restarted.listAccounts()).accounts[0].email).toBe('original@example.test')
  await restarted.removeAccount(account.id)
  expect(await codexKeyringEntry(home, 'read')).toBeNull()
})

linux('replaces only a complete staged login and cleans its private slot', async () => {
  const { service, add } = await harness()
  const { home, account, quota } = await add()
  const stage = join(home, '.orca-reauth-login')
  const reauth = () => service.reauthenticateAccount(account.id)
  await signIn('abandoned')(stage, 'keyring')
  login = async (path, store) => {
    expect(await codexKeyringEntry(path, 'read')).toBeNull()
    await signIn('cancelled')(path, store)
    throw new Error('cancelled')
  }
  await expect(reauth()).rejects.toThrow('cancelled')
  expect(await codexKeyringEntry(stage, 'read')).toBeNull()
  login = async (path) => {
    await codexKeyringEntry(path, { write: '{}' })
  }
  await expect(reauth()).rejects.toThrow(/incomplete Codex keyring login/i)
  expect(await quota()).toBe('original')
  login = signIn('replacement')
  failWrite = home
  await expect(reauth()).rejects.toThrow('Write failed')
  expect(await quota()).toBe('original')
  failWrite = ''
  setStore(getSystemCodexHomePath(), 'file')
  await signIn('stale')(home, 'file')
  await reauth()
  expect(await quota()).toBe('replacement')
  expect(await codexKeyringEntry(stage, 'read')).toBeNull()
  expect(existsSync(stage)).toBe(false)
  expect(existsSync(join(home, 'auth.json'))).toBe(false)
})

linux(
  'pins fresh auto to file without a bus and preserves legacy file accounts on mirror',
  async () => {
    noBus = true
    setStore(getSystemCodexHomePath(), 'auto')
    const { start, add, store } = await harness()
    const { home, account, quota } = await add()
    expect(await codexStoreSetting(home)).toBe('file')
    writeFileSync(join(home, 'config.toml'), '')
    setStore(getSystemCodexHomePath(), 'keyring')
    const restarted = start()
    await restarted.listAccounts()
    expect(await quota()).toBe('original')
    await restarted.removeAccount(account.id)
    expect(store.getSettings().codexManagedAccounts).toEqual([])
  }
)

linux('never treats corrupt or locked secure entries as a file login or logout', async () => {
  const { service, store, add } = await harness()
  const { home, account, ready, quota, presence } = await add()
  await signIn('stale')(home, 'file')
  await codexKeyringEntry(home, { write: '{}' })
  await expect(ready()).rejects.toThrow()
  expect(await presence()).toBe('unavailable')
  await signIn('original')(home, 'keyring')
  locked = true
  setStore(getSystemCodexHomePath(), 'auto')
  await expect(service.addAccount()).rejects.toThrow()
  await expect(quota()).rejects.toThrow()
  expect(await presence()).toBe('unavailable')
  await expect(service.selectAccount(account.id)).rejects.toThrow(/lock/i)
  await expect(service.consumeCurrentRateLimitResetCredit()).rejects.toThrow(/lock/i)
  expect(store.getCodexResetCreditAttemptLedger().attempts).toEqual([])
  await expect(service.removeAccount(account.id)).rejects.toThrow(/unlock/i)
  expect((await service.listAccounts()).activeAccountId).toBe(account.id)
})

linux(
  'requires the routed owner after root loss while still reading a custom home before setup',
  async () => {
    const custom = getSystemCodexHomePath()
    await signIn('custom')(custom, 'file')
    const signal = new AbortController().signal
    expect((await readCodexBackendTokens({ codexHomePath: custom }, signal))?.accountId).toBe(
      'custom'
    )
    const root = join(testState.userDataDir, 'codex-accounts')
    const target = join(testState.userDataDir, 'redirected')
    mkdirSync(target)
    symlinkSync(target, root)
    const { add } = await harness()
    const { home, presence, quota } = await add()
    await signIn('stale')(home, 'file')
    unlinkSync(root)
    await expect(quota()).rejects.toThrow()
    expect(await presence()).toBe('unavailable')
  }
)

linux('rejects managed account replacements in generic renderer settings', () => {
  expect(sanitizeRendererSettingsUpdate({ codexManagedAccounts: [] })).not.toHaveProperty(
    'codexManagedAccounts'
  )
})

linux.each([false, true])(
  'reads and pins a legacy auto file login (headless %s)',
  async (headless) => {
    setStore(getSystemCodexHomePath(), 'file')
    const { add } = await harness()
    const { home, quota, presence, ready } = await add()
    setStore(home, 'auto')
    noBus = headless
    expect(await presence()).toBe('present')
    expect(await quota()).toBe('original')
    expect(await codexStoreSetting(home)).toBe('auto')
    expect(await ready()).toBe(true)
    expect(await codexStoreSetting(home)).toBe('file')
  }
)

linux('distinguishes a signed-out auto home from a damaged file login', async () => {
  const { add } = await harness()
  const { home, ready, presence } = await add()
  setStore(home, 'auto')
  await codexKeyringEntry(home, 'delete')
  expect(await presence()).toBe('absent')
  await expect(ready()).rejects.toMatchObject({ code: 'ENOENT' })
  writeFileSync(join(home, 'auth.json'), '{}')
  expect(await presence()).toBe('unavailable')
})

linux.each([false, true])(
  'reauthenticates signed-out auto accounts (headless %s)',
  async (headless) => {
    const { service, add } = await harness()
    const { account, home, quota } = await add()
    setStore(home, 'auto')
    await codexKeyringEntry(home, 'delete')
    noBus = headless
    login = signIn('new')
    await service.reauthenticateAccount(account.id)
    expect(await codexStoreSetting(home)).toBe(headless ? 'file' : 'keyring')
    expect(await quota()).toBe('new')
  }
)

linux('can select a signed-out keyring account', async () => {
  const { service, add } = await harness()
  const { home, account } = await add()
  await service.selectAccount(null)
  await codexKeyringEntry(home, 'delete')
  expect((await service.selectAccount(account.id)).activeAccountId).toBe(account.id)
})
