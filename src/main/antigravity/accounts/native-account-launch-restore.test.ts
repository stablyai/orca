import { afterEach, describe, expect, it, vi } from 'vitest'
import { AntigravityAccountService } from './native-account-service'
import { credential, harness, refreshedWithoutIdToken } from './native-account-test-fixtures'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('saved login reads at selection entry', () => {
  it.each(['manual', 'automatic', 'chat'])(
    'protects the selected login before %s starts',
    async (mode) => {
      const h = harness()
      h.backend.automaticSelection = async () => true
      const a = (await h.service.addCurrentAccount()).activeAccountId!
      const renewed = credential('b', 2)
      h.setNative(renewed)
      const b = (await h.service.addCurrentAccount()).activeAccountId!
      if (mode === 'chat') {
        await h.service.selectAccount(b)
        h.setNative(credential('a'))
      } else {
        await h.service.selectAccount(a)
      }
      const service = new AntigravityAccountService(
        h.store,
        h.backend,
        Date.now,
        {
          current: () => h.getVault().selectedAccountId,
          signInHoldsLogin: () => false,
          mayHaveDrifted: (id) => id === a
        },
        () => true
      )
      const guard = mode === 'automatic' ? { source: a, prepare: async () => () => {} } : undefined
      const switching =
        mode === 'chat'
          ? service.prepareForLaunch({ mayPrompt: false })
          : service.selectAccount(b, undefined, guard)
      let valid = renewed
      const read = service.readSavedLogin(b, async () => {
        valid = credential('b', 3)
        return valid
      })
      const other = service.readSavedLogin(a, async () => true)
      await Promise.all([switching, read, other])
      expect(h.getNative() === valid).toBe(true)
      expect(read).toBeNull()
      expect(other).not.toBeNull()
      await expect(service.readSavedLogin(b, async () => true)).resolves.toBe(true)
    }
  )

  it('recovers the holder when the launch wait cannot read the vault', async () => {
    const h = harness()
    const a = (await h.service.addCurrentAccount()).activeAccountId!
    h.backend.readWithoutPrompt = async () => ({ credential: await h.backend.read() })
    const reading = h.service.readSavedLogin(a, async () => true)
    const cause = new Error('transient vault read')
    vi.mocked(h.store.read).mockRejectedValueOnce(cause)
    await expect(h.service.prepareForLaunch({ mayPrompt: false })).rejects.toMatchObject({
      name: 'AntigravityLaunchRestoreError',
      cause,
      holder: a
    })
    await reading
  })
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
    const restarted = new AntigravityAccountService(h.store, h.backend, Date.now, {
      signInHoldsLogin: () => false,
      mayHaveDrifted: () => false
    })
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

    // 4. Native unsaved C with unknown identity (no id_token or id_token_email): never auto-saved, never overwritten.
    vi.mocked(h.backend.write).mockClear()
    const unknownC = refreshedWithoutIdToken(4, 'refresh-unknown-c', null)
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

    // 5. Native unsaved C identified via agy's local id_token_email (no id_token): auto-saves and launches as C.
    const identifiedC = refreshedWithoutIdToken(5, 'refresh-c', 'c@example.invalid')
    h.setNative(identifiedC)
    const launchedC = await h.service.prepareForLaunch()
    expect(launchedC).toBeTruthy()
    expect(h.backend.write).not.toHaveBeenCalled()
    expect(h.getNative()).toBe(identifiedC)
    expect(h.getVault().selectedAccountId).toBe(launchedC)
    expect(h.getVault().accounts).toHaveLength(3)
    expect(h.getVault().accounts[2]).toMatchObject({
      id: launchedC,
      email: 'c@example.invalid',
      subject: null
    })
    expect(warn).toHaveBeenLastCalledWith(
      '[antigravity] launch native account mismatch:',
      expect.objectContaining({
        native: 'c@example.invalid',
        nativeSubject: 'none',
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

  it('keeps the selected account and leaves external native writes in place when an untracked process refreshes another saved account', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = harness(credential('a', 1))
    const a = (await h.service.addCurrentAccount()).activeAccountId!
    h.setNative(credential('b', 2))
    const b = (await h.service.addCurrentAccount()).activeAccountId!
    await h.service.selectAccount(b)
    vi.mocked(h.backend.write).mockClear()

    const refreshedA = refreshedWithoutIdToken(3, 'refresh-1', 'a@example.invalid')
    h.setNative(refreshedA)
    await expect(h.service.prepareForLaunch({ mayPrompt: false })).rejects.toThrow(
      'native Antigravity account changed'
    )
    expect(h.backend.write).not.toHaveBeenCalled()
    expect(h.getNative()).toBe(refreshedA)
    expect(h.getVault().selectedAccountId).toBe(b)
    expect(warn).toHaveBeenCalledWith(
      '[antigravity] launch native account mismatch:',
      expect.objectContaining({
        selected: 'b@example.invalid',
        native: 'a@example.invalid',
        savedMatches: 1,
        outcome: 'kept-selection-external-native'
      })
    )

    warn.mockClear()
    await expect(h.service.prepareForLaunch({ mayPrompt: false, quiet: true })).resolves.toBeNull()
    expect(h.backend.write).not.toHaveBeenCalled()
    expect(h.getNative()).toBe(refreshedA)
    expect(h.getVault().selectedAccountId).toBe(b)

    h.setDriftingAccounts([a])
    expect(await h.service.prepareForLaunch({ mayPrompt: false })).toBe(b)
    expect(h.getNative()).toBe(h.getVault().accounts.find((entry) => entry.id === b)?.credentials)
    expect(h.getVault().selectedAccountId).toBe(b)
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

  it('restores the selected account instead of re-saving a removed login written back before launch', async () => {
    const h = harness(credential('a', 1))
    const a = (await h.service.addCurrentAccount()).activeAccountId!
    const credB = credential('b', 2)
    h.setNative(credB)
    const b = (await h.service.addCurrentAccount()).activeAccountId!
    await h.service.selectAccount(b)
    await h.service.removeAccount(a)
    expect(h.getVault().accounts.map((entry) => entry.id)).toEqual([b])

    // Lingering agy process writes removed account A (even refreshed without id_token) back to native storage.
    const removedA = refreshedWithoutIdToken(3, 'refresh-1', 'a@example.invalid')
    h.setNative(removedA)
    vi.mocked(h.backend.write).mockClear()
    // Quiet background exit must keep main's quiet guard and never write the native login.
    await expect(h.service.prepareForLaunch({ mayPrompt: false, quiet: true })).rejects.toThrow(
      'native Antigravity account changed'
    )
    expect(h.backend.write).not.toHaveBeenCalled()
    expect(h.getNative()).toBe(removedA)

    // Only a real launch restores the selected account B instead of re-saving A.
    expect(await h.service.prepareForLaunch()).toBe(b)
    expect(h.getNative()).toBe(credB)
    expect(h.getVault().selectedAccountId).toBe(b)
    expect(h.getVault().accounts.map((entry) => entry.id)).toEqual([b])

    // A genuinely new unsaved account C is still auto-saved as before.
    const credC = credential('c', 4)
    h.setNative(credC)
    const launchedC = await h.service.prepareForLaunch()
    expect(launchedC).toBeTruthy()
    expect(launchedC).not.toBe(b)
    expect(h.getVault().accounts).toHaveLength(2)
  })

  it('adopts a matched saved account at launch when selectedAccountId is null, while failing closed on unmatched, unread-keychain, or quiet launches', async () => {
    // 1. File-backed host with two saved accounts and selectedAccountId: null adopts live match B.
    const fileH = harness(credential('a', 1))
    const a = (await fileH.service.addCurrentAccount()).activeAccountId!
    fileH.setNative(credential('b', 2))
    const b = (await fileH.service.addCurrentAccount()).activeAccountId!
    expect(fileH.getVault().selectedAccountId).toBeNull()
    expect(await fileH.service.prepareForLaunch({ mayPrompt: false, quiet: true })).toBe('')
    expect(fileH.getVault().selectedAccountId).toBeNull()
    expect(await fileH.service.prepareForLaunch({ mayPrompt: false })).toBe(b)
    expect(fileH.getVault().selectedAccountId).toBe(b)
    expect(fileH.backend.write).not.toHaveBeenCalled()
    expect(a).not.toBe(b)

    // 2. Unmatched external native login with selectedAccountId: null stays unselected without saving.
    const unmatchedH = harness(credential('a', 1))
    await unmatchedH.service.addCurrentAccount()
    const externalC = credential('c', 3)
    unmatchedH.setNative(externalC)
    expect(await unmatchedH.service.prepareForLaunch({ mayPrompt: false })).toBe('')
    expect(unmatchedH.getVault().selectedAccountId).toBeNull()
    expect(unmatchedH.getVault().accounts).toHaveLength(1)
    expect(unmatchedH.getNative()).toBe(externalC)

    // 3. Keychain host adopts cached verifiedLogin match without prompting, and fails closed when unread.
    const kcH = harness(credential('a', 1), { keychain: true })
    await kcH.service.addCurrentAccount()
    kcH.setNative(credential('b', 2))
    const kcB = (await kcH.service.addCurrentAccount()).activeAccountId!
    vi.mocked(kcH.backend.read).mockClear()
    expect(await kcH.service.prepareForLaunch({ mayPrompt: false })).toBe(kcB)
    expect(kcH.getVault().selectedAccountId).toBe(kcB)
    expect(kcH.backend.read).not.toHaveBeenCalled()

    const unreadKc = harness(credential('a', 1), { keychain: true })
    await unreadKc.service.addCurrentAccount()
    unreadKc.setNative(credential('b', 2))
    vi.mocked(unreadKc.backend.read).mockClear()
    expect(await unreadKc.service.prepareForLaunch({ mayPrompt: false })).toBe('')
    expect(unreadKc.getVault().selectedAccountId).toBeNull()
    expect(unreadKc.backend.read).not.toHaveBeenCalled()
  })

  it('never settles a keychain launch on a reused creation time after the fingerprint changes', async () => {
    const cdat = '2026-01-01T00:00:00Z'

    // 1. Explicit selection A + changed fingerprint with unchanged cdat: must read fresh and restore A instead of running on B.
    const selectedH = harness(credential('a', 1), { keychain: true, cdat })
    const a = (await selectedH.service.addCurrentAccount()).activeAccountId!
    selectedH.setNative(credential('b', 2))
    const b = (await selectedH.service.addCurrentAccount()).activeAccountId!
    await selectedH.service.selectAccount(a)
    selectedH.setDriftingAccounts([b])
    selectedH.setNative(credential('b', 3))
    vi.mocked(selectedH.backend.read).mockClear()
    vi.mocked(selectedH.backend.write).mockClear()
    expect(await selectedH.service.prepareForLaunch({ mayPrompt: false })).toBe(a)
    expect(selectedH.backend.read).toHaveBeenCalled()
    expect(selectedH.getNative()).toBe(credential('a', 1))

    // 2. Null selection + changed fingerprint with unchanged cdat: never adopts stale A; mayPrompt:false stays prompt-free,
    //    and a full read keeps selection null for an unmatched login C.
    const unmatchedH = harness(credential('a', 1), { keychain: true, cdat })
    await unmatchedH.service.addCurrentAccount()
    const externalC = credential('c', 2)
    unmatchedH.setNative(externalC)
    vi.mocked(unmatchedH.backend.read).mockClear()
    expect(await unmatchedH.service.prepareForLaunch({ mayPrompt: false })).toBe('')
    expect(unmatchedH.getVault().selectedAccountId).toBeNull()
    expect(unmatchedH.backend.read).not.toHaveBeenCalled()
    expect(await unmatchedH.service.prepareForLaunch()).toBe('')
    expect(unmatchedH.backend.read).toHaveBeenCalledTimes(1)
    expect(unmatchedH.getVault().selectedAccountId).toBeNull()
    expect(unmatchedH.getNative()).toBe(externalC)

    // 3. Null selection + changed fingerprint with unchanged cdat where fresh read returns saved account C: adopts C, not A.
    const savedCH = harness(credential('c', 1), { keychain: true, cdat })
    const savedC = (await savedCH.service.addCurrentAccount()).activeAccountId!
    savedCH.setNative(credential('a', 2))
    await savedCH.service.addCurrentAccount()
    savedCH.setNative(credential('c', 3))
    vi.mocked(savedCH.backend.read).mockClear()
    expect(await savedCH.service.prepareForLaunch()).toBe(savedC)
    expect(savedCH.backend.read).toHaveBeenCalledTimes(1)
    expect(savedCH.getVault().selectedAccountId).toBe(savedC)

    // 4. Exact fingerprint match + null selection + cdat still settles and adopts A without prompting.
    const exactH = harness(credential('a', 1), { keychain: true, cdat })
    const exactA = (await exactH.service.addCurrentAccount()).activeAccountId!
    vi.mocked(exactH.backend.read).mockClear()
    expect(await exactH.service.prepareForLaunch({ mayPrompt: false })).toBe(exactA)
    expect(exactH.backend.read).not.toHaveBeenCalled()
    expect(exactH.getVault().selectedAccountId).toBe(exactA)
  })
})
