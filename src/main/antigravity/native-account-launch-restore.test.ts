import { afterEach, describe, expect, it, vi } from 'vitest'
import { AntigravityAccountService } from './native-account-service'
import { credential, harness, refreshedWithoutIdToken } from './native-account-test-fixtures'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('prepareForLaunch unsaved native login handling', () => {
  it('auto-saves an identified unsaved native login and launches as it without overwriting credentials, while blocking unknown, signed-out, and ambiguous states', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = harness(credential('a', 1), { keychain: true })
    const a = (await h.service.addCurrentAccount()).activeAccountId!
    await h.service.selectAccount(a)
    vi.mocked(h.backend.write).mockClear()

    // 1. Saved A selected + native unsaved B (identified by id_token): auto-saves B, selects B, never writes native.
    const nativeB = credential('b', 2)
    h.setNative(nativeB)
    const launchedB = await h.service.prepareForLaunch()
    expect(launchedB).toBeTruthy()
    expect(launchedB).not.toBe(a)
    expect(h.backend.write).not.toHaveBeenCalled()
    expect(h.getNative()).toBe(nativeB)
    expect(h.getVault()).toMatchObject({
      selectedAccountId: launchedB,
      accounts: [
        { id: a, subject: 'a', credentials: credential('a', 1) },
        { id: launchedB, subject: 'b', email: 'b@example.invalid', credentials: nativeB }
      ]
    })
    // Accounts screen shows B active+saved+selected and A still saved; restart keeps B cached without prompting.
    vi.mocked(h.backend.read).mockClear()
    const restarted = new AntigravityAccountService(
      h.store,
      h.backend,
      Date.now,
      h.lookupIdentity,
      {
        signInHoldsLogin: () => false
      }
    )
    expect(await restarted.listAccounts()).toMatchObject({
      activeAccountId: launchedB,
      selectedAccountId: launchedB,
      accounts: [
        { id: a, email: 'a@example.invalid' },
        { id: launchedB, email: 'b@example.invalid' }
      ]
    })
    expect(h.backend.read).not.toHaveBeenCalled()
    // Warning log names selected vs native labels/redacted ids and outcome only, with no secrets.
    expect(warn).toHaveBeenCalledWith('[antigravity] launch native account mismatch:', {
      selected: 'a@example.invalid',
      selectedId: a.slice(0, 8),
      native: 'b@example.invalid',
      nativeSubject: 'b',
      savedMatches: 0,
      outcome: 'saved-and-launched-native'
    })
    expect(JSON.stringify(warn.mock.calls)).not.toContain('synthetic-2')
    expect(JSON.stringify(warn.mock.calls)).not.toContain('refresh-2')

    // 2. Normal A <-> B switches work after auto-save, and matching launch emits no warning.
    warn.mockClear()
    await h.service.selectAccount(a)
    expect(h.getNative()).toBe(credential('a', 1))
    await h.service.selectAccount(launchedB!)
    expect(h.getNative()).toBe(nativeB)
    expect(await h.service.prepareForLaunch()).toBe(launchedB)
    expect(warn).not.toHaveBeenCalled()

    // 3. Matching saved holder (exactly one): existing restore of selected account still applies.
    h.setNative(refreshedWithoutIdToken(3, 'refresh-1'))
    expect(await h.service.prepareForLaunch()).toBe(launchedB)
    expect(h.getNative()).toBe(nativeB)
    expect(warn).not.toHaveBeenCalled()

    // 4. Native unsaved C with unknown identity (no id_token, lookup fails): never auto-saved, never overwritten.
    vi.mocked(h.backend.write).mockClear()
    const unknownC = refreshedWithoutIdToken(4, 'refresh-unknown-c')
    h.setNative(unknownC)
    await expect(h.service.prepareForLaunch()).rejects.toThrow('native Antigravity account changed')
    expect(h.backend.write).not.toHaveBeenCalled()
    expect(h.getNative()).toBe(unknownC)
    expect(h.getVault().accounts).toHaveLength(2)
    expect(h.getVault().selectedAccountId).toBe(launchedB)
    expect(warn).toHaveBeenLastCalledWith(
      '[antigravity] launch native account mismatch:',
      expect.objectContaining({
        selected: 'b@example.invalid',
        native: 'unidentified',
        savedMatches: 0,
        outcome: 'blocked-unidentified'
      })
    )

    // 5. Native unsaved C identified via userinfo lookup (no id_token): auto-saves and launches as C.
    h.lookupIdentity.mockResolvedValueOnce({
      issuer: 'https://accounts.google.com',
      subject: 'c-subject-12345',
      email: 'c@example.invalid'
    })
    const identifiedC = refreshedWithoutIdToken(5, 'refresh-c')
    h.setNative(identifiedC)
    const launchedC = await h.service.prepareForLaunch()
    expect(launchedC).toBeTruthy()
    expect(h.backend.write).not.toHaveBeenCalled()
    expect(h.getNative()).toBe(identifiedC)
    expect(h.getVault().selectedAccountId).toBe(launchedC)
    expect(h.getVault().accounts).toHaveLength(3)
    expect(warn).toHaveBeenLastCalledWith(
      '[antigravity] launch native account mismatch:',
      expect.objectContaining({
        native: 'c@example.invalid',
        nativeSubject: 'c-subjec',
        savedMatches: 0,
        outcome: 'saved-and-launched-native'
      })
    )

    // 6. Signed-out native login (null): blocked without overwriting or mutating vault.
    warn.mockClear()
    h.setNative(null)
    await expect(h.service.prepareForLaunch()).rejects.toThrow('native Antigravity account changed')
    expect(h.backend.write).not.toHaveBeenCalled()
    expect(h.getNative()).toBeNull()
    expect(h.getVault().selectedAccountId).toBe(launchedC)
    expect(warn).toHaveBeenCalledWith(
      '[antigravity] launch native account mismatch:',
      expect.objectContaining({
        native: 'signed-out',
        savedMatches: 0,
        outcome: 'blocked-signed-out'
      })
    )

    // 7. Sign-in in progress or quiet background restore: never auto-saves an unsaved native login.
    warn.mockClear()
    const nativeD = credential('d', 7)
    h.setNative(nativeD)
    h.setSignInHeld(true)
    await expect(h.service.prepareForLaunch()).rejects.toThrow('sign-in is in progress')
    expect(h.getVault().accounts).toHaveLength(3)
    expect(h.getNative()).toBe(nativeD)
    h.setSignInHeld(false)
    const fileHarness = harness(credential('a', 1))
    const fa = (await fileHarness.service.addCurrentAccount()).activeAccountId!
    await fileHarness.service.selectAccount(fa)
    fileHarness.setNative(nativeD)
    await expect(fileHarness.service.prepareForLaunch({ quiet: true })).rejects.toThrow(
      'native Antigravity account changed'
    )
    expect(fileHarness.getVault().accounts).toHaveLength(1)
    expect(fileHarness.getNative()).toBe(nativeD)

    // 8. Ambiguous match (multiple saved accounts match current): blocked without auto-save or overwrite.
    warn.mockClear()
    const vaultWithDup = h.getVault()
    vaultWithDup.accounts.push({
      ...vaultWithDup.accounts[0],
      id: 'dup-a-id'
    })
    await h.store.write(vaultWithDup)
    h.setNative(credential('a', 6))
    await expect(h.service.prepareForLaunch()).rejects.toThrow('native Antigravity account changed')
    expect(h.backend.write).not.toHaveBeenCalled()
    expect(h.getNative()).toBe(credential('a', 6))
    expect(warn).toHaveBeenCalledWith(
      '[antigravity] launch native account mismatch:',
      expect.objectContaining({
        native: 'a@example.invalid',
        savedMatches: 2,
        outcome: 'blocked-ambiguous'
      })
    )
  })

  it('preserves existing vault and native login if auto-save fails mid-write', async () => {
    const h = harness(credential('a', 1))
    const a = (await h.service.addCurrentAccount()).activeAccountId!
    await h.service.selectAccount(a)
    const beforeVault = h.getVault()
    vi.mocked(h.backend.write).mockClear()
    vi.mocked(h.store.write).mockRejectedValueOnce(
      new Error('Antigravity account snapshots could not be saved.')
    )

    const nativeB = credential('b', 2)
    h.setNative(nativeB)
    await expect(h.service.prepareForLaunch()).rejects.toThrow('could not be saved')
    expect(h.backend.write).not.toHaveBeenCalled()
    expect(h.getNative()).toBe(nativeB)
    expect(h.getVault()).toEqual(beforeVault)
  })
})
