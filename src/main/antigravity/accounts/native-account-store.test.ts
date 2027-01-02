import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  _resetSecretStoreForTests,
  getSecretStore,
  setSecretStore,
  type SecretStore
} from '#shared/secure-storage/secret-store'
import { createEncryptedAntigravityAccountStore } from './native-account-store'
import { AntigravityAccountService } from './native-account-service'
import { credential, harness, refreshedWithoutIdToken } from './native-account-test-fixtures'
import { createAntigravityWindowsCredentialBackend } from '../credentials/native-windows-credentials'
import { parseAntigravityWindowsSnapshot } from '../credentials/native-windows-token-decode'
import {
  createFakeWindowsSecurity,
  FAKE_USER_SID,
  INHERITED_SDDL
} from '#shared/secure-storage/windows-security-addon.test-fixture'
import { hardenedDaclSddl } from '#shared/secure-storage/windows-secure-dacl'
import { openOrcadSecret, sealOrcadSecret } from '../../orcad/credentials/orcad-secret-sealing'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '#shared/secure-storage/windows-security-addon'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-agy-vault-test-'))
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' }),
    encryptString: (value) => Buffer.from(`sealed:${Buffer.from(value).toString('base64')}`),
    decryptString: (value) => {
      if (!value.toString().startsWith('sealed:')) {
        throw new Error('synthetic decrypt failure')
      }
      return Buffer.from(value.toString().slice(7), 'base64').toString()
    }
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  resetWindowsSecurityLoadForTests()
  rmSync(dir, { recursive: true, force: true })
  _resetSecretStoreForTests()
})

describe('protected Antigravity account snapshots', () => {
  it.skipIf(process.platform === 'win32').each([
    [
      '{"auth_method":"consumer","access_token":"fixture-access","refresh_token":"typed-grant"}',
      ''
    ],
    [
      '{"auth_method":"old","AUTH_METHOD":"consumer","token":{"ACCESS_TOKEN":"fixture-access","access_token":null,"refresh_token":"typed-grant"}}',
      'consumer'
    ]
  ])(
    'keeps typed Windows snapshots usable through durable actions and refresh: %s',
    async (raw, authMethod) => {
      // Real filesystem publication here complements the separate native Windows ACL contracts.
      vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
      for (const key of [
        'SSH_TTY',
        'SSH_CLIENT',
        'SSH_CONNECTION',
        'WSL_DISTRO_NAME',
        'WSL_INTEROP'
      ]) {
        vi.stubEnv(key, '')
      }
      const fake = createFakeWindowsSecurity()
      setWindowsSecurityForTests(fake)
      const backend = createAntigravityWindowsCredentialBackend(dir, () => false)
      const path = join(dir, 'typed-vault')
      const store = () => createEncryptedAntigravityAccountStore(path, backend.parse)
      const reopen = () => new AntigravityAccountService(store(), backend, Date.now)
      const native = (contents: string) =>
        fake.writeGenericCredential('gemini:antigravity', 'antigravity', Buffer.from(contents))
      native(credential('prior'))
      let service = reopen()
      const prior = (await service.addCurrentAccount()).activeAccountId!
      native(raw)
      const typed = (await service.addCurrentAccount({ keepUnidentified: true })).activeAccountId!
      expect(typed).not.toBe(prior)
      expect((await store().read()).accounts.map((account) => account.credentials)).toEqual([
        credential('prior'),
        raw
      ])
      service = reopen()
      expect(await service.listAccounts()).toMatchObject({
        activeAccountId: typed,
        currentAccount: { subject: null, authMethod }
      })
      await service.selectAccount(prior)
      expect(new TextDecoder().decode(fake.readGenericCredential('gemini:antigravity')!)).toBe(
        credential('prior')
      )
      const encrypt = getSecretStore().encryptString
      vi.spyOn(getSecretStore(), 'encryptString')
        .mockImplementationOnce(encrypt)
        .mockImplementation(() => {
          throw new Error('synthetic final publication failure')
        })
      await expect(service.selectAccount(typed)).rejects.toThrow('could not be saved')
      expect(new TextDecoder().decode(fake.readGenericCredential('gemini:antigravity')!)).toBe(raw)
      service = reopen()
      expect(await service.listAccounts()).toMatchObject({
        activeAccountId: typed,
        selectedAccountId: prior
      })
      expect((await store().read()).pendingManualSelection).toBe(typed)
      vi.mocked(getSecretStore().encryptString).mockRestore()
      expect(await service.prepareForLaunch()).toBe(typed)
      expect((await service.selectAccount(typed)).selectedAccountId).toBe(typed)
      const refreshed = authMethod
        ? '{"AUTH_METHOD":"consumer","TOKEN":{"ACCESS_TOKEN":"rotated","REFRESH_TOKEN":"typed-grant"}}'
        : '{"ACCESS_TOKEN":"rotated","REFRESH_TOKEN":"typed-grant"}'
      native(refreshed)
      expect((await service.listAccounts()).activeAccountId).toBe(typed)
      expect((await store().read()).accounts.map((account) => account.credentials)).toEqual([
        credential('prior'),
        refreshed
      ])
      service = reopen()
      expect(await service.listAccounts()).toMatchObject({
        activeAccountId: typed,
        selectedAccountId: typed,
        accounts: [
          { id: prior, subject: 'prior' },
          { id: typed, subject: null }
        ]
      })
      await service.selectAccount(prior)
      await service.removeAccount(typed)
      expect(await reopen().listAccounts()).toMatchObject({
        activeAccountId: prior,
        selectedAccountId: prior,
        accounts: [{ id: prior, subject: 'prior' }]
      })
      expect((await store().read()).accounts.map((account) => account.credentials)).toEqual([
        credential('prior')
      ])
    }
  )

  it('preserves readable bytes when adding an account or refreshing a token exceeds the encrypted cap', async () => {
    function paddedCredential(subject: string, bytes: number) {
      const prefix = `${credential(subject).slice(0, -1)},"padding":"`
      return `${prefix}${'x'.repeat(bytes - Buffer.byteLength(`${prefix}"}`))}"}`
    }
    const h = harness()
    await h.service.addCurrentAccount()
    const template = h.getVault().accounts[0]
    const vault = {
      selectedAccountId: null,
      accounts: Array.from({ length: 52 }, (_, i) => ({
        ...template,
        id: `large-${i}`,
        subject: `large-${i}`,
        credentials: paddedCredential(`large-${i}`, 60000)
      }))
    }
    const cap = 4 * 1024 * 1024
    const encryptedSize = () => getSecretStore().encryptString(JSON.stringify(vault)).length
    for (const account of vault.accounts.slice(0, -1)) {
      const growth = Math.min(5000, Math.floor(((cap - encryptedSize() - 1024) * 3) / 4))
      if (growth <= 0) {
        break
      }
      account.credentials = paddedCredential(account.subject, 60000 + growth)
    }
    expect(encryptedSize()).toBeLessThanOrEqual(cap)
    expect(cap - encryptedSize()).toBeLessThan(2000)
    const path = join(dir, 'vault')
    const store = createEncryptedAntigravityAccountStore(path)
    await store.write(vault)
    const before = readFileSync(path)
    const service = new AntigravityAccountService(store, h.backend)
    h.setNative(paddedCredential('new-account', 60000))
    await expect(service.addCurrentAccount()).rejects.toThrow('could not be saved')
    expect(readFileSync(path).equals(before)).toBe(true)
    expect((await store.read()).accounts).toHaveLength(52)
    h.setNative(paddedCredential('large-51', 65000))
    await expect(service.listAccounts()).rejects.toThrow('could not be saved')
    expect(readFileSync(path).equals(before)).toBe(true)
    expect((await store.read()).accounts).toHaveLength(52)
  })

  it('persists a selected account with exact provider fields and private permissions across restart', async () => {
    const h = harness()
    const state = await h.service.addCurrentAccount()
    const vault = h.getVault()
    vault.selectedAccountId = state.activeAccountId
    const path = join(dir, 'accounts', 'vault')
    await createEncryptedAntigravityAccountStore(path).write(vault)
    expect(readFileSync(path, 'utf8')).not.toContain('synthetic-1')
    if (process.platform !== 'win32') {
      expect(statSync(path).mode & 0o077).toBe(0)
    }
    expect(await createEncryptedAntigravityAccountStore(path).read()).toEqual(vault)
    expect(
      (await createEncryptedAntigravityAccountStore(path).read()).accounts[0].credentials
    ).toBe(credential('a'))
    const typedStore = createEncryptedAntigravityAccountStore(path, parseAntigravityWindowsSnapshot)
    expect(await typedStore.read()).toEqual(vault)
    for (const mismatch of [{ authMethod: 'inconsistent' }, { subject: 'inconsistent' }]) {
      await typedStore.write({
        ...vault,
        accounts: vault.accounts.map((account) => ({ ...account, ...mismatch }))
      })
      const before = readFileSync(path)
      await expect(typedStore.read()).rejects.toThrow('preserved')
      expect(readFileSync(path)).toEqual(before)
    }
  })

  it('refuses unavailable encryption without changing saved bytes', async () => {
    const h = harness()
    await h.service.addCurrentAccount()
    const path = join(dir, 'vault')
    const store = createEncryptedAntigravityAccountStore(path)
    await store.write(h.getVault())
    const before = readFileSync(path)
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => 'unprotected',
      encryptString: () => {
        throw new Error('must not encrypt')
      },
      decryptString: () => {
        throw new Error('must not decrypt')
      }
    })
    await expect(store.write({ accounts: [], selectedAccountId: null })).rejects.toThrow(
      'Protected secret storage'
    )
    await expect(store.read()).rejects.toThrow('Protected secret storage')
    expect(readFileSync(path).equals(before)).toBe(true)
  })

  it.each<[string, SecretStore]>([
    [
      'the Linux basic_text built-in key',
      {
        isEncryptionAvailable: () => true,
        describeProtectionGap: () => 'Secrets are obfuscated with a built-in key',
        describeSealing: () => ({ kind: 'none', reason: 'built-in key' }),
        encryptString: () => {
          throw new Error('must not encrypt')
        },
        decryptString: () => {
          throw new Error('must not decrypt')
        }
      }
    ],
    [
      'a store that cannot describe its seal',
      {
        isEncryptionAvailable: () => true,
        describeProtectionGap: () => null,
        encryptString: () => {
          throw new Error('must not encrypt')
        },
        decryptString: () => {
          throw new Error('must not decrypt')
        }
      }
    ]
  ])('still refuses %s, leaving saved bytes unchanged', async (_label, weakStore) => {
    const h = harness()
    await h.service.addCurrentAccount()
    const path = join(dir, 'vault')
    await createEncryptedAntigravityAccountStore(path).write(h.getVault())
    const before = readFileSync(path)
    setSecretStore(weakStore)
    await expect(
      createEncryptedAntigravityAccountStore(path).write({ accounts: [], selectedAccountId: null })
    ).rejects.toThrow('Protected secret storage')
    expect(readFileSync(path).equals(before)).toBe(true)
  })

  it.each([
    credential('b', 2),
    JSON.stringify(JSON.parse(credential('b', 2)), (key, value) =>
      key === 'refresh_token' ? undefined : value
    )
  ])(
    'forgets active account #%# without changing agy or saving it again on switch or sign-in',
    async (login) => {
      const h = harness()
      const a = (await h.service.addCurrentAccount()).activeAccountId!
      h.setNative(login)
      const b = (await h.service.addCurrentAccount()).activeAccountId!
      expect((await h.service.selectAccount(b)).selectedAccountId).toBe(b)

      expect(await h.service.removeAccount(b)).toMatchObject({
        activeAccountId: null,
        selectedAccountId: null,
        accounts: [{ id: a }],
        currentAccount: { subject: 'b' }
      })
      expect(h.getNative()).toBe(login)
      const beforeSignIn = { keepUnidentified: true, skipRemoved: true }
      expect((await h.service.addCurrentAccount(beforeSignIn)).accounts).toMatchObject([{ id: a }])
      expect((await h.service.selectAccount(a)).accounts.map(({ id }) => id)).toEqual([a])
      h.setNative(credential('c', 3))
      expect((await h.service.addCurrentAccount(beforeSignIn)).accounts).toMatchObject([
        { id: a },
        { subject: 'c' }
      ])
    }
  )

  it('keeps a removed account removed when agy writes its login back after a restart, but saves a new sign-in', async () => {
    const path = join(dir, 'vault')
    const h = harness()
    const start = () =>
      new AntigravityAccountService(createEncryptedAntigravityAccountStore(path), h.backend)
    const service = start()
    const a = (await service.addCurrentAccount()).activeAccountId!
    h.setNative(credential('b', 2))
    const b = (await service.addCurrentAccount()).activeAccountId!
    await service.selectAccount(a)
    await service.removeAccount(b)
    h.setNative(refreshedWithoutIdToken(3, 'refresh-2', 'b@example.invalid'))

    const restarted = start()
    expect((await restarted.selectAccount(a)).accounts.map(({ id }) => id)).toEqual([a])
    expect(h.getNative()).toBe(credential('a'))
    expect(JSON.stringify(await createEncryptedAntigravityAccountStore(path).read())).not.toContain(
      'refresh-2'
    )

    h.setNative(credential('b', 4))
    expect((await restarted.selectAccount(a)).accounts).toMatchObject([{ id: a }, { subject: 'b' }])
  })

  it('keeps an unnamed login when signing in over it, through a restart and a later named token', async () => {
    const unnamed = refreshedWithoutIdToken(1, 'refresh-1', null)
    const h = harness(unnamed)
    await expect(h.service.addCurrentAccount()).rejects.toThrow(
      "Orca can't tell which Google account agy is signed in to."
    )
    expect(h.getVault().accounts).toEqual([])
    await h.service.addCurrentAccount({ keepUnidentified: true })
    const path = join(dir, 'vault')
    const store = createEncryptedAntigravityAccountStore(path)
    await store.write(h.getVault())
    expect(await store.read()).toMatchObject({
      accounts: [{ email: null, subject: null, credentials: unnamed }]
    })
    h.setNative(credential('b', 2))
    const restarted = new AntigravityAccountService(store, h.backend, Date.now)
    const id = (await store.read()).accounts[0].id
    await restarted.selectAccount(id)
    expect(h.getNative()).toBe(unnamed)
    // agy's next token for that grant names it; the vault takes the name and still reads.
    h.setNative(credential('a', 1))
    await restarted.listAccounts()
    expect(await store.read()).toMatchObject({
      accounts: [{ id, subject: 'a', credentials: credential('a', 1) }, { subject: 'b' }]
    })
  })

  it.skipIf(process.platform === 'win32')(
    'refuses a broadly readable persisted snapshot',
    async () => {
      const h = harness()
      await h.service.addCurrentAccount()
      const path = join(dir, 'vault')
      const store = createEncryptedAntigravityAccountStore(path)
      await store.write(h.getVault())
      chmodSync(path, 0o644)
      await expect(store.read()).rejects.toThrow('preserved')
    }
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'refuses an unreadable vault folder instead of treating it as empty',
    async () => {
      const h = harness()
      await h.service.addCurrentAccount()
      h.setNative(credential('b', 2))
      await h.service.addCurrentAccount()
      const vaultDir = join(dir, 'accounts')
      const path = join(vaultDir, 'vault')
      const store = createEncryptedAntigravityAccountStore(path)
      await store.write(h.getVault())

      chmodSync(vaultDir, 0o000)
      try {
        await expect(store.read()).rejects.toThrow('file access')
      } finally {
        chmodSync(vaultDir, 0o700)
      }

      expect((await store.read()).accounts.map((account) => account.subject)).toEqual(['a', 'b'])
    }
  )

  it('reads a Windows vault with inherited permissions without changing them, then saves it privately', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const fake = createFakeWindowsSecurity()
    setWindowsSecurityForTests(fake)
    const h = harness()
    await h.service.addCurrentAccount()
    const vault = h.getVault()
    const path = join(dir, 'vault')
    const store = createEncryptedAntigravityAccountStore(path)
    await store.write(vault)
    fake.calls.length = 0
    fake.dacls.set(path, INHERITED_SDDL)

    expect(await store.read()).toEqual(vault)
    expect(fake.calls).toEqual([])
    expect(fake.dacls.get(path)).toBe(INHERITED_SDDL)

    const updated = { ...vault, selectedAccountId: vault.accounts[0].id }
    await store.write(updated)
    const creates = fake.callsFor('create')
    expect(creates).toHaveLength(1)
    expect(creates[0]).toMatchObject({
      op: 'create',
      sddl: hardenedDaclSddl(FAKE_USER_SID, false)
    })
    expect(await store.read()).toEqual(updated)
  })

  it('refuses a vault with a flipped byte and leaves the saved bytes unchanged', async () => {
    const key = Buffer.alloc(32, 7)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' }),
      encryptString: (value) => sealOrcadSecret(key, value),
      decryptString: (value) => openOrcadSecret(key, value)
    })
    const h = harness()
    await h.service.addCurrentAccount()
    const path = join(dir, 'vault')
    const store = createEncryptedAntigravityAccountStore(path)
    await store.write(h.getVault())
    const corrupted = Buffer.from(readFileSync(path))
    corrupted[corrupted.length - 1] ^= 0x01
    writeFileSync(path, corrupted)

    await expect(store.read()).rejects.toThrow('failed stage: decryption')
    expect(readFileSync(path).equals(corrupted)).toBe(true)
  })

  it('adopts selectedAccountId when saving a sign-in over an unselected vault without overriding an existing selection', async () => {
    const h = harness(credential('a', 1))
    const savedA = await h.service.addCurrentAccount()
    expect(savedA.selectedAccountId).toBeNull()

    // Direct addCurrentAccount for a second login keeps selectedAccountId null rather than pinning A against native B.
    h.setNative(credential('b', 2))
    const savedB = await h.service.addCurrentAccount()
    expect(savedB.activeAccountId).not.toBe(savedA.activeAccountId)
    expect(savedB.selectedAccountId).toBeNull()

    // Completing an in-app sign-in with replacing: null adopts the new login when nothing was selected.
    h.setNative(credential('c', 3))
    const adoptedC = await h.service.addCurrentAccount({ replacing: null })
    expect(adoptedC.selectedAccountId).toBe(adoptedC.activeAccountId)

    // Once a selection exists, replacing: null never overrides it.
    h.setNative(credential('d', 4))
    const savedD = await h.service.addCurrentAccount({ replacing: null })
    expect(savedD.selectedAccountId).toBe(adoptedC.activeAccountId)
  })
})
