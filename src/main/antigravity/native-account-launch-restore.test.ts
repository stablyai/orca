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
        signInHoldsLogin: () => false,
        mayHaveDrifted: () => false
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

    // 3. Matching saved holder (exactly one) with a drifting old process: restores selected account.
    h.setDriftingAccounts([a])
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

  it.each([false, true])(
    'blocks instead of saving B when native changes to C during reconcile identity lookup (keychain=%s)',
    async (keychain) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const h = harness(credential('a', 1), { keychain })
      const a = (await h.service.addCurrentAccount()).activeAccountId!
      await h.service.selectAccount(a)

      const nativeB = refreshedWithoutIdToken(2, 'refresh-b')
      const nativeC = credential('c', 3)
      h.setNative(nativeB)
      h.lookupIdentity.mockImplementationOnce(async () => {
        h.setNative(nativeC)
        return {
          issuer: 'https://accounts.google.com',
          subject: 'b',
          email: 'b@example.invalid'
        }
      })

      await expect(h.service.prepareForLaunch()).rejects.toThrow(
        'native Antigravity account changed'
      )
      expect(h.getNative()).toBe(nativeC)
      expect(h.getVault()).toMatchObject({
        selectedAccountId: a,
        accounts: [{ id: a, subject: 'a' }]
      })
      expect(warn).toHaveBeenCalledWith(
        '[antigravity] launch native account mismatch:',
        expect.objectContaining({ outcome: 'blocked-changed' })
      )
    }
  )

  it('preserves a concurrent renameAccount completed while auto-save awaits savedAs', async () => {
    const h = harness(credential('a', 1), { keychain: true })
    const a = (await h.service.addCurrentAccount()).activeAccountId!
    await h.service.selectAccount(a)

    // Leave an unidentified verifiedLogin entry so savedAs() awaits readWithoutPrompt().
    const vault = h.getVault()
    vault.verifiedLogin = {
      fingerprint: 'revision-stale',
      email: null,
      subject: null,
      authMethod: 'consumer',
      accountId: null,
      expiryRead: true
    }
    await h.store.write(vault)

    const nativeB = credential('b', 2)
    h.setNative(nativeB)
    let releaseRead!: () => void
    let savedAsReached!: () => void
    const reached = new Promise<void>((resolve) => {
      savedAsReached = resolve
    })
    const origQuiet = h.backend.readWithoutPrompt!
    let calls = 0
    h.backend.readWithoutPrompt = vi.fn(async () => {
      calls += 1
      // Call 1: quietNow in restore(), Call 2: read() after-check, Call 3: savedAs().
      if (calls === 3) {
        savedAsReached()
        await new Promise<void>((resolve) => {
          releaseRead = resolve
        })
      }
      return origQuiet()
    })

    const launch = h.service.prepareForLaunch()
    await reached
    const rename = h.service.renameAccount(a, 'Work account')
    releaseRead()
    await Promise.all([launch, rename])

    expect(h.getVault().accounts.find((entry) => entry.id === a)?.displayName).toBe('Work account')
  })

  it('caches a failed launch identity lookup per access token when all saved accounts are unnamed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = harness(refreshedWithoutIdToken(1, 'refresh-a'))
    const a = (await h.service.addCurrentAccount({ keepUnidentified: true })).activeAccountId!
    await h.service.selectAccount(a)
    h.lookupIdentity.mockClear()

    h.setNative(refreshedWithoutIdToken(2, 'refresh-b'))
    await expect(h.service.prepareForLaunch()).rejects.toThrow('native Antigravity account changed')
    await expect(h.service.prepareForLaunch()).rejects.toThrow('native Antigravity account changed')
    expect(h.lookupIdentity).toHaveBeenCalledTimes(1)
  })

  it('never performs a second keychain read on an unsettled keychain item during auto-save', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = harness(credential('a', 1), { keychain: true })
    const a = (await h.service.addCurrentAccount()).activeAccountId!
    await h.service.selectAccount(a)

    // Unsettled keychain revision causes reconcile() to return fingerprint=null.
    h.backend.readWithoutPrompt = vi.fn(async () => ({
      fingerprint: 'revision-unsettled',
      stableFrom: 0,
      settled: false
    }))
    vi.mocked(h.backend.read).mockClear()

    // Identified by id_token (no network lookup): succeeds with a single keychain read.
    const nativeB = credential('b', 2)
    h.setNative(nativeB)
    const launchedB = await h.service.prepareForLaunch({ mayPrompt: false })
    expect(launchedB).toBeTruthy()
    expect(launchedB).not.toBe(a)
    expect(h.backend.read).toHaveBeenCalledTimes(1)

    // Identified by Google lookup on an unsettled keychain item: blocks without a second keychain read.
    vi.mocked(h.backend.read).mockClear()
    h.setNative(refreshedWithoutIdToken(3, 'refresh-c'))
    h.lookupIdentity.mockResolvedValueOnce({
      issuer: 'https://accounts.google.com',
      subject: 'c',
      email: 'c@example.invalid'
    })
    await expect(h.service.prepareForLaunch({ mayPrompt: false })).rejects.toThrow(
      'native Antigravity account changed'
    )
    expect(h.backend.read).toHaveBeenCalledTimes(1)
  })

  it('adopts external saved switches, skips quiet restores, and preserves state on failure or lookup change', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const credB = credential('b', 2)
    const addAB = async (opts?: { keychain?: boolean }) => {
      const inst = harness(credential('a', 1), opts)
      const aId = (await inst.service.addCurrentAccount()).activeAccountId!
      inst.setNative(credB)
      const bId = (await inst.service.addCurrentAccount()).activeAccountId!
      await inst.service.selectAccount(aId)
      vi.mocked(inst.backend.write).mockClear()
      inst.setNative(credB)
      return { inst, aId, bId }
    }
    const { inst: h, aId: a, bId: b } = await addAB({ keychain: true })
    expect((await h.service.listAccounts()).restoresSelectionAtLaunch).toBe(true)
    const read = await h.service.readCurrentAccount()
    expect([read.activeAccountId, read.selectedAccountId, read.restoresSelectionAtLaunch]).toEqual([
      b,
      a,
      undefined
    ])
    expect(await h.service.prepareForLaunch({ mayPrompt: false })).toBe(b)
    expect(h.backend.write).not.toHaveBeenCalled()
    expect([h.getNative(), h.getVault().selectedAccountId]).toEqual([credB, b])
    expect(warn).toHaveBeenLastCalledWith(
      '[antigravity] launch native account mismatch:',
      expect.objectContaining({ savedMatches: 1, outcome: 'adopted-saved-native' })
    )
    vi.mocked(h.backend.read).mockClear()
    const restarted = new AntigravityAccountService(
      h.store,
      h.backend,
      Date.now,
      h.lookupIdentity,
      { signInHoldsLogin: () => false, mayHaveDrifted: () => false }
    )
    expect(await restarted.prepareForLaunch({ mayPrompt: false })).toBe(b)
    expect(h.backend.read).not.toHaveBeenCalled()
    await h.service.selectAccount(a)
    expect(h.getNative()).toBe(credential('a', 1))

    const { inst: fileH, aId: fa } = await addAB()
    expect(await fileH.service.prepareForLaunch({ mayPrompt: false, quiet: true })).toBeNull()
    expect(fileH.backend.write).not.toHaveBeenCalled()
    expect(fileH.getVault().selectedAccountId).toBe(fa)
    vi.mocked(fileH.store.write).mockRejectedValueOnce(new Error('could not be saved'))
    await expect(fileH.service.prepareForLaunch()).rejects.toThrow('could not be saved')
    expect([fileH.getNative(), fileH.getVault().selectedAccountId]).toEqual([credB, fa])
    const nativeC = credential('c', 4)
    fileH.setNative(refreshedWithoutIdToken(3, 'refresh-b-rotated'))
    fileH.lookupIdentity.mockImplementationOnce(async () => {
      fileH.setNative(nativeC)
      return { issuer: 'https://accounts.google.com', subject: 'b', email: 'b@example.invalid' }
    })
    await expect(fileH.service.prepareForLaunch()).rejects.toThrow(
      'native Antigravity account changed'
    )
    expect(fileH.backend.write).not.toHaveBeenCalled()
    expect([fileH.getNative(), fileH.getVault().selectedAccountId]).toEqual([nativeC, fa])
  })
})
