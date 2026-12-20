import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  _resetRequireOsBackedCredentialProtectionForTests,
  setRequireOsBackedCredentialProtectionResolver
} from '../../shared/secure-storage/credential-protection-requirement'
import {
  _resetSecretStoreForTests,
  getSecretStore,
  setSecretStore,
  type SecretStore
} from '../../shared/secure-storage/secret-store'
import { createEncryptedAntigravityAccountStore } from './native-account-store'
import { AntigravityAccountService } from './native-account-service'
import { credential, harness, refreshedWithoutIdToken } from './native-account-test-fixtures'
import { createAntigravityWindowsCredentialBackend } from './native-windows-credentials'
import { AntigravityKeychainAccessError, keychainAccessIsBrief } from './native-macos-credentials'
import { parseAntigravityWindowsSnapshot } from './native-windows-token-decode'
import { createFakeWindowsSecurity } from '../../shared/secure-storage/windows-security-addon.test-fixture'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '../../shared/secure-storage/windows-security-addon'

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
  _resetRequireOsBackedCredentialProtectionForTests()
  _resetSecretStoreForTests()
})

describe('protected Antigravity account snapshots', () => {
  it('persists a complete reorder without changing the selected login or another vault', async () => {
    const native = harness(credential('alpha', 1))
    const path = join(dir, 'host')
    const reopen = () =>
      new AntigravityAccountService(
        createEncryptedAntigravityAccountStore(path),
        native.backend,
        undefined,
        undefined,
        () => true
      )
    const service = reopen()
    const alpha = (await service.addCurrentAccount()).activeAccountId!
    native.setNative(credential('bravo', 2))
    const bravo = (await service.addCurrentAccount()).activeAccountId!
    await service.selectAccount(alpha)
    const otherStore = createEncryptedAntigravityAccountStore(join(dir, 'distro'))
    await otherStore.write(await createEncryptedAntigravityAccountStore(path).read())
    await service.reorderAccounts([bravo, alpha])
    expect(await reopen().readSelection()).toEqual({
      selectedAccountId: alpha,
      accountIds: [bravo, alpha]
    })
    expect((await otherStore.read()).accounts.map(({ id }) => id)).toEqual([alpha, bravo])
    expect(native.getNative()).toBe(credential('alpha', 1))

    native.setNative(credential('charlie', 3))
    const adding = service.addCurrentAccount()
    const staleOrder = service.reorderAccounts([alpha, bravo])
    const charlie = (await adding).activeAccountId!
    await expect(staleOrder).rejects.toThrow('accounts changed')
    await expect(service.reorderAccounts([alpha, alpha, charlie])).rejects.toThrow(
      'accounts changed'
    )
    expect((await reopen().readSelection()).accountIds).toEqual([bravo, alpha, charlie])
    await service.removeAccount(bravo)
    expect((await reopen().listAccounts()).accounts.map(({ id }) => id)).toEqual([alpha, charlie])
  })

  it('persists custom display names across restarts, switches, refreshes, and merges without prompting keychain', async () => {
    const h = harness(credential('alpha', 1), { keychain: true })
    const path = join(dir, 'rename-vault')
    const store = () => createEncryptedAntigravityAccountStore(path)
    const reopen = () => new AntigravityAccountService(store(), h.backend, Date.now)
    const service = reopen()
    const alpha = (await service.addCurrentAccount()).activeAccountId!
    h.setNative(credential('bravo', 2))
    const bravo = (await service.addCurrentAccount()).activeAccountId!
    await service.selectAccount(alpha)
    vi.mocked(h.backend.read).mockClear()

    // Rename trims whitespace, persists without prompting keychain, and leaves native login untouched.
    const renamed = await service.renameAccount(alpha, '  Work Pro  ')
    expect(h.backend.read).not.toHaveBeenCalled()
    expect(renamed).toEqual({ accountId: alpha, displayName: 'Work Pro' })
    expect(h.getNative()).toBe(credential('alpha', 1))

    // Concurrent renames while a keychain prompt is waiting both persist atomically without lost writes.
    let releasePrompt!: () => void
    vi.mocked(h.backend.read).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releasePrompt = () => resolve(null)
        })
    )
    const promptingRead = service.readCurrentAccount()
    await expect(
      Promise.all([
        service.renameAccount(alpha, 'Primary Pro'),
        service.renameAccount(bravo, 'Secondary')
      ])
    ).resolves.toEqual([
      { accountId: alpha, displayName: 'Primary Pro' },
      { accountId: bravo, displayName: 'Secondary' }
    ])
    releasePrompt()
    await promptingRead
    expect(
      (await store().read()).accounts.map(({ id, displayName }) => ({ id, displayName }))
    ).toEqual([
      { id: alpha, displayName: 'Primary Pro' },
      { id: bravo, displayName: 'Secondary' }
    ])
    await service.renameAccount(alpha, 'Work Pro')

    // Survives restart, account switch, and token refresh.
    const restarted = reopen()
    expect((await restarted.listAccounts()).accounts.find((a) => a.id === alpha)?.displayName).toBe(
      'Work Pro'
    )
    await restarted.selectAccount(bravo)
    await restarted.selectAccount(alpha)
    h.setNative(refreshedWithoutIdToken(3, 'refresh-1'))
    await restarted.readCurrentAccount()
    expect((await store().read()).accounts.find((a) => a.id === alpha)?.displayName).toBe(
      'Work Pro'
    )

    // Blank clears the name; overlong name rejects without altering saved bytes.
    const cleared = await restarted.renameAccount(alpha, '   ')
    expect(cleared).toEqual({ accountId: alpha, displayName: null })
    const bytesBeforeReject = readFileSync(path)
    await expect(restarted.renameAccount(alpha, 'x'.repeat(121))).rejects.toThrow('at most 120')
    expect(readFileSync(path).equals(bytesBeforeReject)).toBe(true)

    // Malformed displayName metadata in vault JSON is sanitized instead of failing decryption.
    const rawVault = await store().read()
    await store().write({
      ...rawVault,
      accounts: rawVault.accounts.map((account) =>
        account.id === alpha
          ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulating corrupt optional metadata in vault JSON.
            ({ ...account, displayName: 'x'.repeat(200) } as typeof account)
          : account
      )
    })
    expect((await store().read()).accounts.find((a) => a.id === alpha)?.displayName).toBeUndefined()

    // Renaming an unnamed login before a named token appears preserves the alias through merge.
    const mergeHarness = harness(refreshedWithoutIdToken(1, 'refresh-1', null))
    const unnamedId = (await mergeHarness.service.addCurrentAccount({ keepUnidentified: true }))
      .activeAccountId!
    await mergeHarness.service.renameAccount(unnamedId, 'Primary Alias')
    mergeHarness.setNative(credential('a', 2))
    const namedId = (await mergeHarness.service.addCurrentAccount()).activeAccountId!
    await mergeHarness.service.selectAccount(unnamedId)
    mergeHarness.setNative(credential('a', 1))
    const merged = await mergeHarness.service.listAccounts()
    expect(merged.accounts).toMatchObject([{ id: namedId, displayName: 'Primary Alias' }])
  })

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
      const before = readFileSync(path)
      vi.spyOn(getSecretStore(), 'encryptString').mockImplementationOnce(() => {
        throw new Error('synthetic final publication failure')
      })
      await expect(service.selectAccount(typed)).rejects.toThrow('could not be saved')
      expect(new TextDecoder().decode(fake.readGenericCredential('gemini:antigravity')!)).toBe(raw)
      expect(readFileSync(path)).toEqual(before)
      service = reopen()
      expect(await service.listAccounts()).toMatchObject({
        activeAccountId: typed,
        selectedAccountId: prior
      })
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

  it('reports only the failing vault-read stage while preserving saved bytes', async () => {
    const path = join(dir, 'vault')
    const store = createEncryptedAntigravityAccountStore(path)
    await store.write({ accounts: [], selectedAccountId: null })
    const secret = 'secret-account@example.invalid'
    const encrypted = (value: string) => getSecretStore().encryptString(value)
    const cases = [
      ['file access', Buffer.alloc(4 * 1024 * 1024 + 1, secret)],
      ['decryption', Buffer.from(secret)],
      ['JSON parsing', encrypted(`{"secret":"${secret}"`)],
      ['account validation', encrypted(JSON.stringify({ accounts: secret }))]
    ] as const

    for (const [stage, bytes] of cases) {
      writeFileSync(path, bytes)
      const before = readFileSync(path)
      await expect(store.read()).rejects.toThrow(
        new Error(
          `Antigravity account snapshots could not be read (failed stage: ${stage}); the existing vault was preserved.`
        )
      )
      // Buffer#equals compares bytes natively; toEqual walks the 4 MiB oversize case one element
      // at a time, which took seconds under Bun and timed the test out on loaded CI runners.
      expect(readFileSync(path).equals(before)).toBe(true)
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

  it('saves through a host-key seal that reports a protection gap', async () => {
    // The headless server keeps its key beside the vault and always reports that gap; refusing it
    // left Antigravity accounts unsaveable there while every other credential saved fine (#50266).
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => 'sealed with a key kept beside the vault',
      describeSealing: () => ({
        kind: 'host-key',
        warning: 'sealed with a key kept beside the vault'
      }),
      encryptString: (value) => Buffer.from(`sealed:${Buffer.from(value).toString('base64')}`),
      decryptString: (value) => {
        if (!value.toString().startsWith('sealed:')) {
          throw new Error('synthetic decrypt failure')
        }
        return Buffer.from(value.toString().slice(7), 'base64').toString()
      }
    })
    const h = harness()
    await h.service.addCurrentAccount()
    const vault = h.getVault()
    const path = join(dir, 'vault')
    await createEncryptedAntigravityAccountStore(path).write(vault)
    const saved = readFileSync(path).toString()
    expect(saved).not.toContain(vault.accounts[0].credentials)
    expect(await createEncryptedAntigravityAccountStore(path).read()).toEqual(vault)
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

  it('refuses a mock keychain only when OS-backed protection is required', async () => {
    const h = harness()
    await h.service.addCurrentAccount()
    const path = join(dir, 'vault')
    await createEncryptedAntigravityAccountStore(path).write(h.getVault())
    const before = readFileSync(path)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' }),
      mockKeychain: () => true,
      encryptString: () => {
        throw new Error('must not encrypt')
      },
      decryptString: () => {
        throw new Error('must not decrypt')
      }
    })

    setRequireOsBackedCredentialProtectionResolver(() => true)
    await expect(
      createEncryptedAntigravityAccountStore(path).write({ accounts: [], selectedAccountId: null })
    ).rejects.toThrow('Protected secret storage')
    expect(readFileSync(path).equals(before)).toBe(true)

    // With the requirement off the mock guard no longer refuses; the write now reaches the
    // encrypt call (which this fake makes throw), proving the refusal above was the requirement's.
    setRequireOsBackedCredentialProtectionResolver(() => false)
    await expect(
      createEncryptedAntigravityAccountStore(path).write({ accounts: [], selectedAccountId: null })
    ).rejects.toThrow('could not be saved')
  })

  it('keeps the selected account launchable across refreshes and a local email-matched grant rotation without calling fetch', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const h = harness()
    const store = createEncryptedAntigravityAccountStore(join(dir, 'vault'))
    const service = new AntigravityAccountService(store, h.backend)
    const id = (await service.addCurrentAccount()).activeAccountId!
    await service.selectAccount(id)
    h.setNative(refreshedWithoutIdToken(2))
    await service.prepareForLaunch()
    const restarted = new AntigravityAccountService(store, h.backend, Date.now)
    h.setNative(refreshedWithoutIdToken(3))
    expect(await restarted.listAccounts()).toMatchObject({
      activeAccountId: id,
      selectedAccountId: id,
      currentAccount: { subject: 'a', identityKnown: true }
    })
    await restarted.prepareForLaunch()
    expect((await store.read()).accounts[0].credentials).toBe(refreshedWithoutIdToken(3))
    h.setNative(refreshedWithoutIdToken(4, 'refresh-other-grant', null))
    await expect(restarted.prepareForLaunch()).rejects.toThrow('native Antigravity account changed')

    const rotated = refreshedWithoutIdToken(5, 'refresh-rotated', 'A@EXAMPLE.INVALID')
    h.setNative(rotated)
    await restarted.prepareForLaunch()
    expect((await store.read()).accounts).toMatchObject([
      { id, subject: 'a', email: 'a@example.invalid', credentials: rotated }
    ])
    expect(fetchSpy).not.toHaveBeenCalled()

    h.setNative(refreshedWithoutIdToken(6, 'refresh-other-grant', 'someone-else@example.invalid'))
    await expect(restarted.prepareForLaunch()).rejects.toThrow('native Antigravity account changed')
    expect(h.backend.write).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('restores the selected account at launch after another running agy refreshes a saved login over it', async () => {
    const h = harness()
    const selected = (await h.service.addCurrentAccount()).activeAccountId!
    h.setNative(credential('b', 2))
    const b = (await h.service.addCurrentAccount()).activeAccountId!
    await h.service.selectAccount(selected)
    // An agy still running on b refreshes its token and writes b's login back.
    h.setDriftingAccounts([b])
    const refreshedB = refreshedWithoutIdToken(3, 'refresh-2', 'b@example.invalid')
    h.setNative(refreshedB)
    // Orca's own sign-in may be about to put an unsaved login there: never restore over it.
    h.setSignInHeld(true)
    await expect(h.service.prepareForLaunch()).rejects.toThrow('sign-in is in progress')
    expect(h.getNative()).toBe(refreshedB)
    h.setSignInHeld(false)
    await h.service.prepareForLaunch()
    expect(h.getNative()).toBe(credential('a'))
    expect(h.getVault()).toMatchObject({
      selectedAccountId: selected,
      accounts: [{ credentials: credential('a') }, { credentials: refreshedB }]
    })
  })

  it('names a keychain login only from a read made while its item is unchanged, and never reads it to list', async () => {
    const h = harness(credential('a'), { keychain: true })
    const store = createEncryptedAntigravityAccountStore(join(dir, 'vault'))
    const launchRestore = { signInHoldsLogin: () => false, mayHaveDrifted: () => false }
    const service = new AntigravityAccountService(store, h.backend, Date.now, launchRestore)
    const unread = {
      activeAccountId: null,
      currentAccount: { email: null, subject: null, identityKnown: false, unread: true }
    }
    expect(await service.listAccounts()).toMatchObject(unread)
    expect(h.backend.read).not.toHaveBeenCalled()

    const id = (await service.addCurrentAccount()).activeAccountId!
    await service.selectAccount(id)
    vi.mocked(h.backend.read).mockClear()
    const named = {
      activeAccountId: id,
      currentAccount: { email: 'a@example.invalid', subject: 'a', identityKnown: true }
    }
    expect(await service.listAccounts()).toMatchObject(named)
    // The name outlives a restart while agy's keychain item is unchanged.
    const restarted = new AntigravityAccountService(store, h.backend, Date.now, launchRestore)
    expect(await restarted.listAccounts()).toMatchObject(named)
    await restarted.prepareForLaunch({ mayPrompt: false })
    expect(h.backend.read).not.toHaveBeenCalled()

    // A cache an older build wrote says nothing of expiry: listed unread until read, yet a launch
    // still settles from it without reading.
    const { verifiedLogin, ...older } = await store.read()
    const { expiryRead: _expiryRead, ...olderLogin } = verifiedLogin!
    await store.write({ ...older, verifiedLogin: olderLogin })
    expect(await restarted.listAccounts()).toMatchObject({ ...unread, selectedAccountId: id })
    await restarted.prepareForLaunch({ mayPrompt: false })
    expect(h.backend.read).not.toHaveBeenCalled()
    await store.write({ ...older, verifiedLogin })

    // agy rewrote its login: which account it holds is unknown until Orca reads it again.
    h.setNative(refreshedWithoutIdToken(2))
    expect(await restarted.listAccounts()).toMatchObject({ ...unread, selectedAccountId: id })
    expect(h.backend.read).not.toHaveBeenCalled()
    // A launch reads it once, and the next listing names it from that read.
    await restarted.prepareForLaunch()
    expect(h.backend.read).toHaveBeenCalledTimes(1)
    expect(await restarted.listAccounts()).toMatchObject({ activeAccountId: id })
    expect(h.backend.read).toHaveBeenCalledTimes(1)

    // A chat's brief read that fails stops chats asking; a launch's refused read isn't asked again
    // under the same revision.
    h.setNative(refreshedWithoutIdToken(3))
    let brief = false
    vi.mocked(h.backend.read).mockImplementationOnce(async () => {
      brief = keychainAccessIsBrief()
      throw new AntigravityKeychainAccessError('antigravityKeychainUnanswered')
    })
    await expect(restarted.prepareForLaunch({ mayPrompt: false })).rejects.toThrow(
      "The keychain didn't answer."
    )
    expect(brief).toBe(true)
    vi.mocked(h.backend.read).mockRejectedValueOnce(new Error('denied'))
    await expect(restarted.prepareForLaunch()).rejects.toThrow('denied')
    await expect(restarted.prepareForLaunch()).rejects.toThrow('denied')
    h.setNative(refreshedWithoutIdToken(4))
    await expect(restarted.prepareForLaunch({ mayPrompt: false })).rejects.toThrow(
      'keychain access'
    )
    expect(h.backend.read).toHaveBeenCalledTimes(3)
  })

  it('lets a later chat restore the selection after a sign-in, not a keychain refusal, held one back', async () => {
    const h = harness(credential('a'), { keychain: true })
    const selected = (await h.service.addCurrentAccount()).activeAccountId!
    h.setNative(credential('b', 2))
    const b = (await h.service.addCurrentAccount()).activeAccountId!
    await h.service.selectAccount(selected)
    h.setDriftingAccounts([b])
    h.setNative(refreshedWithoutIdToken(3, 'refresh-2', 'b@example.invalid'))
    h.setSignInHeld(true)
    await expect(h.service.prepareForLaunch({ mayPrompt: false })).rejects.toThrow(
      'sign-in is in progress'
    )
    h.setSignInHeld(false)
    await h.service.prepareForLaunch({ mayPrompt: false })
    expect(h.getNative()).toBe(credential('a'))
  })

  it('removes the selected account after agy signs in to an unidentified login, unblocking launches', async () => {
    const h = harness()
    const id = (await h.service.addCurrentAccount()).activeAccountId!
    await h.service.selectAccount(id)
    await expect(h.service.removeAccount(id)).rejects.toThrow('Switch agy to another account')
    const unidentified = refreshedWithoutIdToken(2, 'refresh-unidentified', null)
    h.setNative(unidentified)
    await expect(h.service.prepareForLaunch()).rejects.toThrow('native Antigravity account changed')
    expect(await h.service.removeAccount(id)).toMatchObject({
      accounts: [],
      activeAccountId: null,
      selectedAccountId: null,
      currentAccount: { subject: null, identityKnown: false }
    })
    await h.service.prepareForLaunch()
    expect(h.getNative()).toBe(unidentified)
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
      accounts: [{ id, subject: 'a', credentials: credential('a', 1) }]
    })
  })

  it('merges a login saved without a name into the saved account a later named token identifies it as', async () => {
    const h = harness(refreshedWithoutIdToken(1, 'refresh-1', null))
    const unnamed = (await h.service.addCurrentAccount({ keepUnidentified: true })).activeAccountId!
    h.setNative(credential('a', 2))
    const named = (await h.service.addCurrentAccount()).activeAccountId!
    await h.service.selectAccount(unnamed)
    // agy refreshes the first grant and its token now names the same account.
    h.setNative(credential('a', 1))
    expect(await h.service.listAccounts()).toMatchObject({
      activeAccountId: named,
      selectedAccountId: named
    })
    expect(h.getVault().accounts).toMatchObject([
      { id: named, subject: 'a', credentials: credential('a', 1) }
    ])
    await h.service.prepareForLaunch()
    expect(h.getNative()).toBe(credential('a', 1))

    // Also merges when the unnamed row was appended after the already-named owner.
    const hAfter = harness(credential('a', 1))
    const ownerId = (await hAfter.service.addCurrentAccount()).activeAccountId!
    hAfter.setNative(refreshedWithoutIdToken(2, 'refresh-2', null))
    await hAfter.service.addCurrentAccount({ keepUnidentified: true })
    hAfter.setNative(credential('a', 2))
    expect(await hAfter.service.listAccounts()).toMatchObject({ activeAccountId: ownerId })
    expect(hAfter.getVault().accounts).toMatchObject([
      { id: ownerId, subject: 'a', credentials: credential('a', 2) }
    ])
  })

  it('lists a keychain login saved without a name as its saved account after a restart', async () => {
    const h = harness(refreshedWithoutIdToken(1, 'refresh-1', null), { keychain: true })
    const store = createEncryptedAntigravityAccountStore(join(dir, 'vault'))
    const open = () => new AntigravityAccountService(store, h.backend, Date.now)
    const service = open()
    await service.readCurrentAccount()
    expect(await service.listAccounts()).toMatchObject({
      activeAccountId: null,
      currentAccount: { subject: null, identityKnown: false }
    })
    const id = (await service.addCurrentAccount({ keepUnidentified: true })).activeAccountId!
    expect(id).toBeTruthy()
    expect(await open().listAccounts()).toMatchObject({ activeAccountId: id })
  })

  it('moves the selection to a login signed in over the selected one, so launches keep it', async () => {
    const h = harness(credential('a'))
    const { accounts } = await h.service.addCurrentAccount()
    await h.service.selectAccount(accounts[0].id)
    h.setNative(credential('b', 2))
    // Another save can reach the new login first; the sign-in's own save still moves the selection.
    await h.service.addCurrentAccount()
    const saved = await h.service.addCurrentAccount({ replacing: accounts[0].id })
    const b = saved.accounts.find((account) => account.subject === 'b')
    expect(saved.selectedAccountId).toBe(b?.id)
    // An account selected apart from the one signed in over keeps its selection.
    h.setNative(credential('c', 3))
    expect(
      (await h.service.addCurrentAccount({ replacing: accounts[0].id })).selectedAccountId
    ).toBe(b?.id)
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
})

it("reports a switch as soon as agy's login is written, even when the check after it fails", async () => {
  const h = harness(credential('b'))
  await h.service.addCurrentAccount()
  h.setNative(credential('a'))
  const accounts = (await h.service.addCurrentAccount()).accounts
  const b = accounts.find((account) => account.subject === 'b')!.id
  const write = h.backend.write
  h.backend.write = vi.fn(async (contents, expected) => {
    const written = await write(contents, expected)
    h.backend.read = vi.fn(async () => {
      throw new Error('keyring unavailable')
    })
    return written
  })
  const switched = vi.fn()
  await expect(h.service.selectAccount(b, switched)).rejects.toThrow()
  expect(switched).toHaveBeenCalledTimes(1)
})

it('uses the Darwin async protection adapter without sync safeStorage calls and bounds stalled crypto', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  const syncSpy = vi.fn(() => {
    throw new Error('sync safeStorage must not run on Darwin async path')
  })
  let asyncProtected = true
  let stallSeal: Promise<Buffer> | null = null
  let stallUnseal: Promise<string> | null = null
  setSecretStore({
    isEncryptionAvailable: syncSpy,
    describeProtectionGap: () => null,
    describeSealing: syncSpy,
    encryptString: syncSpy,
    decryptString: syncSpy,
    asyncProtection: {
      isProtectedAsync: async () => asyncProtected,
      sealAsync: async (plainText) =>
        stallSeal ?? Buffer.from(`async:${Buffer.from(plainText).toString('base64')}`),
      unsealAsync: async (cipher) => {
        if (stallUnseal) {
          return stallUnseal
        }
        if (!cipher.toString().startsWith('async:')) {
          throw new Error('bad cipher')
        }
        return Buffer.from(cipher.toString().slice(6), 'base64').toString()
      }
    }
  })

  const path = join(dir, 'darwin-async-vault')
  const store = createEncryptedAntigravityAccountStore(path, undefined, 40)
  const h = harness(credential('alpha', 1))
  const service = new AntigravityAccountService(store, h.backend)
  const added = await service.addCurrentAccount()
  expect(added.accounts).toHaveLength(1)
  expect((await store.read()).accounts[0]?.id).toBe(added.accounts[0]?.id)
  expect(syncSpy).not.toHaveBeenCalled()

  // Withheld/unavailable async protection fails closed without falling back to sync.
  asyncProtected = false
  await expect(store.read()).rejects.toThrow('Protected secret storage is unavailable')
  expect(syncSpy).not.toHaveBeenCalled()
  asyncProtected = true

  // Stalled sealAsync rejects before write and preserves the existing vault even after late completion.
  const beforeBytes = readFileSync(path)
  const lateSeal = Promise.withResolvers<Buffer>()
  stallSeal = lateSeal.promise
  await expect(store.write({ accounts: [], selectedAccountId: null })).rejects.toThrow(
    'could not be saved'
  )
  lateSeal.resolve(Buffer.from('async:e30='))
  await lateSeal.promise
  const afterBytes = readFileSync(path)
  expect(afterBytes.length).toBe(beforeBytes.length)
  expect(afterBytes.equals(beforeBytes)).toBe(true)
  stallSeal = null

  // Stalled unsealAsync rejects without publishing late plaintext.
  const lateUnseal = Promise.withResolvers<string>()
  stallUnseal = lateUnseal.promise
  await expect(store.read()).rejects.toThrow('failed stage: decryption')
  lateUnseal.resolve('{}')
  stallUnseal = null
  expect((await store.read()).accounts).toHaveLength(1)
})
