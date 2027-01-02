import { describe, expect, it, vi } from 'vitest'
import { recordInactiveAntigravityUsageReadings } from '../accounts/native-account-inactive-usage'
import {
  AntigravitySelectionSuperseded,
  reconcilePendingAntigravitySelection
} from './native-account-selection-commit'
import { AntigravityKeychainAccessError, keychainAccessIsBrief } from './native-macos-credentials'
import { resolveAntigravityLogin } from '../accounts/native-account-state'
import {
  AntigravityAccountService,
  type AntigravityCredentialBackend
} from '../accounts/native-account-service'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount
} from '../accounts/native-account-store'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import {
  credential,
  harness,
  refreshedWithoutIdToken
} from '../accounts/native-account-test-fixtures'

function makeCredential(
  subject: string,
  authMethod: string,
  token: { accessToken: string; refreshToken?: string },
  email = `${subject}@example.invalid`
) {
  const claims = {
    iss: 'https://accounts.google.com',
    sub: subject,
    email,
    email_verified: true
  }
  return JSON.stringify({
    auth_method: authMethod,
    id_token: `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.synthetic`,
    token: {
      access_token: token.accessToken,
      ...(token.refreshToken ? { refresh_token: token.refreshToken } : {}),
      expiry: '2030-01-01T00:00:00Z'
    }
  })
}

function savedAccount(
  id: string,
  subject: string,
  authMethod: string,
  credentials: string
): StoredAntigravityAccount {
  return {
    id,
    email: `${subject}@example.invalid`,
    subject,
    authMethod,
    credentials,
    createdAt: 1,
    updatedAt: 1
  }
}

function createServiceHarness(initialVault: AntigravityAccountVault, initialNative: string | null) {
  let vault = structuredClone(initialVault)
  let native = initialNative
  const store: AntigravityAccountStore = {
    read: vi.fn(async () => structuredClone(vault)),
    write: vi.fn(async (next) => {
      vault = structuredClone(next)
    })
  }
  const backend: AntigravityCredentialBackend = {
    read: vi.fn(async () => (native ? parseAntigravityNativeCredential(native) : null)),
    write: vi.fn(async (contents, expected, beforeWrite) => {
      beforeWrite?.()
      if (native !== expected) {
        throw new Error('native conflict')
      }
      native = contents
    }),
    automaticSelection: vi.fn(async () => true)
  }
  const service = new AntigravityAccountService(
    store,
    backend,
    () => 1000,
    undefined,
    () => true
  )
  return {
    service,
    store,
    backend,
    getVault: () => structuredClone(vault),
    getNative: () => native,
    setNative: (next: string | null) => {
      native = next
    }
  }
}

const reconcileDeps = {
  parseCredential: parseAntigravityNativeCredential,
  resolveLogin: resolveAntigravityLogin
}

describe('concurrent Antigravity vault edits', () => {
  function threeAccounts() {
    const accounts = ['a', 'b', 'c'].map((id, i) =>
      savedAccount(id, id, 'consumer', credential(id, i + 1))
    )
    return createServiceHarness({ accounts, selectedAccountId: 'a' }, accounts[0].credentials)
  }

  it('keeps a renewal of C while refreshing A on the way to B', async () => {
    const h = threeAccounts()
    h.setNative(refreshedWithoutIdToken(4))
    vi.mocked(h.store.read).mockImplementationOnce(async () => {
      const snapshot = h.getVault()
      await h.service.runPromptFreeUsageOp(
        (deps) =>
          recordInactiveAntigravityUsageReadings(deps, { runtime: 'host', wslDistro: null }, [
            {
              accountId: 'c',
              originalCredentials: credential('c', 3),
              refreshedCredentials: credential('c', 5)
            }
          ]),
        'parallel'
      )
      return snapshot
    })
    await h.service.selectAccount('b')
    expect(h.getVault().accounts[2].credentials === credential('c', 5)).toBe(true)
    expect(h.getVault().accounts[0].credentials === refreshedWithoutIdToken(4)).toBe(true)
  })

  it.each([false, true])(
    'keeps a rename during automatic selection (rollback %s)',
    async (rollback) => {
      const h = threeAccounts()
      const selection = h.service.selectAccount('b', undefined, {
        source: 'a',
        prepare: async () => {
          await h.service.renameAccount('c', 'Work')
          return () => {
            if (rollback) {
              throw new AntigravitySelectionSuperseded()
            }
          }
        }
      })
      await (rollback
        ? expect(selection).rejects.toBeInstanceOf(AntigravitySelectionSuperseded)
        : selection)
      expect(h.getVault().accounts[2].displayName).toBe('Work')
      expect(h.getVault().pendingAutomaticSelection).toBeUndefined()
      expect(h.getVault().selectedAccountId).toBe(rollback ? 'a' : 'b')
    }
  )
})

describe('guarded Antigravity GCP leave and pending reconciliation', () => {
  it('rejects a guarded switch without writing when a GCP source has same subject but drifted contents', async () => {
    const gcpSaved = makeCredential('gcp-a', 'gcp', { accessToken: 'gcp-token-1' })
    const gcpDrifted = makeCredential('gcp-a', 'gcp', { accessToken: 'gcp-token-2' })
    const oauthB = credential('oauth-b', 2)
    const h = createServiceHarness(
      {
        accounts: [
          savedAccount('a', 'gcp-a', 'gcp', gcpSaved),
          savedAccount('b', 'oauth-b', 'consumer', oauthB)
        ],
        selectedAccountId: 'a'
      },
      gcpDrifted
    )
    const prepare = vi.fn(async () => () => {})

    await expect(
      h.service.selectAccount('b', undefined, { source: 'a', prepare })
    ).rejects.toBeInstanceOf(AntigravitySelectionSuperseded)

    expect(prepare).not.toHaveBeenCalled()
    expect(h.backend.write).not.toHaveBeenCalled()
    expect(h.getNative()).toBe(gcpDrifted)
    expect(h.getVault().pendingAutomaticSelection).toBeUndefined()
  })

  it('never equates absent grants for non-GCP logins during guarded switch or reconciliation', async () => {
    const businessA = makeCredential('biz-a', 'business', { accessToken: 'biz-token-1' })
    const businessWithRefresh = makeCredential('biz-r', 'business', {
      accessToken: 'biz-token-2',
      refreshToken: 'biz-refresh-1'
    })
    const grantlessConsumer = makeCredential('cons-a', 'consumer', { accessToken: 'cons-token-1' })
    const oauthB = credential('oauth-b', 2)

    for (const [subject, authMethod, creds] of [
      ['biz-a', 'business', businessA],
      ['biz-r', 'business', businessWithRefresh],
      ['cons-a', 'consumer', grantlessConsumer]
    ] as const) {
      const saved = savedAccount('a', subject, authMethod, creds)
      const parsed = parseAntigravityNativeCredential(creds)
      expect(reconcileDeps.resolveLogin([saved], parsed)).toMatchObject({
        status: 'match',
        account: saved
      })

      const h = createServiceHarness(
        {
          accounts: [saved, savedAccount('b', 'oauth-b', 'consumer', oauthB)],
          selectedAccountId: 'a'
        },
        creds
      )
      await expect(
        h.service.selectAccount('b', undefined, { source: 'a', prepare: async () => () => {} })
      ).rejects.toBeInstanceOf(AntigravitySelectionSuperseded)
      expect(h.backend.write).not.toHaveBeenCalled()

      const vault: AntigravityAccountVault = {
        accounts: [saved, savedAccount('b', 'oauth-b', 'consumer', oauthB)],
        selectedAccountId: 'a',
        pendingAutomaticSelection: 'b'
      }
      expect(reconcilePendingAntigravitySelection(vault, parsed, reconcileDeps)).toBe(false)
      expect(vault.pendingAutomaticSelection).toBe('b')
    }
  })

  it('reconciles a pending switch involving GCP across crash before and after native publication', async () => {
    const gcpA = makeCredential('gcp-a', 'gcp', { accessToken: 'gcp-token-1' })
    const gcpB = makeCredential('gcp-b', 'gcp', { accessToken: 'gcp-token-2' })
    const oauthC = credential('oauth-c', 3)

    // Crash before native write (native still holds previous GCP account a).
    const beforeWrite = createServiceHarness(
      {
        accounts: [
          savedAccount('a', 'gcp-a', 'gcp', gcpA),
          savedAccount('c', 'oauth-c', 'consumer', oauthC)
        ],
        selectedAccountId: 'a',
        pendingAutomaticSelection: 'c'
      },
      gcpA
    )
    const beforeState = await beforeWrite.service.readCurrentAccount()
    expect(beforeState.selectedAccountId).toBe('a')
    expect(beforeWrite.getVault().pendingAutomaticSelection).toBeUndefined()

    // Crash after native write to a pending GCP destination (native holds pending GCP account b).
    const afterWriteToGcp = createServiceHarness(
      {
        accounts: [
          savedAccount('c', 'oauth-c', 'consumer', oauthC),
          savedAccount('b', 'gcp-b', 'gcp', gcpB)
        ],
        selectedAccountId: 'c',
        pendingAutomaticSelection: 'b'
      },
      gcpB
    )
    const afterState = await afterWriteToGcp.service.readCurrentAccount()
    expect(afterState.selectedAccountId).toBe('b')
    expect(afterWriteToGcp.getVault().pendingAutomaticSelection).toBeUndefined()

    // Crash after native write leaving GCP a to pending personal OAuth c.
    const afterLeaveGcp = createServiceHarness(
      {
        accounts: [
          savedAccount('a', 'gcp-a', 'gcp', gcpA),
          savedAccount('c', 'oauth-c', 'consumer', oauthC)
        ],
        selectedAccountId: 'a',
        pendingAutomaticSelection: 'c'
      },
      oauthC
    )
    const afterLeaveState = await afterLeaveGcp.service.readCurrentAccount()
    expect(afterLeaveState.selectedAccountId).toBe('c')
    expect(afterLeaveGcp.getVault().pendingAutomaticSelection).toBeUndefined()
  })
})

describe('selecting an account over a login no saved account holds', () => {
  async function signedInOverSelected(next: string) {
    const h = harness(credential('a'))
    const a = (await h.service.addCurrentAccount()).activeAccountId!
    await h.service.selectAccount(a)
    h.setNative(next)
    return { h, a }
  }

  it.each([
    ['named', credential('b', 2)],
    ['unnamed', refreshedWithoutIdToken(2, 'refresh-2', null)]
  ])('saves a %s login first, so it can be selected again', async (_, unsaved) => {
    const { h, a } = await signedInOverSelected(unsaved)

    const state = await h.service.selectAccount(a)

    expect(h.getNative()).toBe(credential('a'))
    expect(state).toMatchObject({ activeAccountId: a, selectedAccountId: a })
    expect(state.accounts).toHaveLength(2)
    await h.service.selectAccount(state.accounts.find(({ id }) => id !== a)!.id)
    expect(h.getNative()).toBe(unsaved)
  })

  it('refuses the switch and leaves the login alone when it cannot be saved', async () => {
    const { h, a } = await signedInOverSelected(credential('b', 2))
    const before = h.getVault()
    vi.mocked(h.store.write).mockRejectedValueOnce(new Error('vault write failed'))

    await expect(h.service.selectAccount(a)).rejects.toThrow('vault write failed')

    expect(h.getNative()).toBe(credential('b', 2))
    expect(h.getVault()).toEqual(before)
  })
})

describe('Antigravity usage reads and guarded automatic selection', () => {
  const hostTarget = { runtime: 'host' as const, wslDistro: null }

  function threeAccounts() {
    const accounts = ['a', 'b', 'c'].map((id, i) =>
      savedAccount(id, id, 'consumer', credential(id, i + 1))
    )
    return createServiceHarness({ accounts, selectedAccountId: 'a' }, accounts[0].credentials)
  }

  it('allows a usage read started between prepare and publish for a terminal, but blocks a chat', async () => {
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    try {
      const h = threeAccounts()
      const switched = vi.fn()
      let queuedRead:
        | Promise<{ selected: string | null; native: string | null } | undefined>
        | undefined
      let queuedList: Promise<{ selectedAccountId: string | null }> | undefined

      const selection = h.service.selectAccount('b', switched, {
        source: 'a',
        kind: 'terminal',
        prepare: async () => {
          queuedRead = h.service.runPromptFreeUsageOp(async ({ store, backend }) => ({
            selected: (await store.read()).selectedAccountId,
            native: (await backend.read())?.contents ?? null
          }))
          queuedList = h.service.listAccounts()
          await Promise.resolve()
          return () => {}
        }
      })

      const state = await selection
      expect(state.selectedAccountId).toBe('b')
      expect(h.getNative()).toBe(credential('b', 2))
      expect(switched).toHaveBeenCalledTimes(1)
      expect(await queuedRead).toEqual({ selected: 'b', native: credential('b', 2) })
      expect((await queuedList)?.selectedAccountId).toBe('b')

      const chat = threeAccounts()
      let chatRead: Promise<string | undefined> | undefined
      await expect(
        chat.service.selectAccount('b', undefined, {
          source: 'a',
          kind: 'chat',
          prepare: async () => {
            chatRead = chat.service.runPromptFreeUsageOp(async () => 'read')
            await Promise.resolve()
            return () => {}
          }
        })
      ).rejects.toMatchObject({ busy: true })
      expect(await chatRead).toBe('read')
      expect(chat.getNative()).toBe(credential('a', 1))
    } finally {
      platform.mockRestore()
    }
  })

  it('saves a renewing B login first and publishes the refreshed login without waiting on C', async () => {
    const h = threeAccounts()
    const bOld = credential('b', 2)
    const bNew = credential('b', 20)
    const saveStarted = Promise.withResolvers<void>()
    const releaseSave = Promise.withResolvers<void>()
    const releaseC = Promise.withResolvers<void>()
    const switched = vi.fn()

    const cRead = h.service.readSavedLogin('c', () => releaseC.promise)
    expect(cRead).not.toBeNull()

    const renewal = h.service.readSavedLogin('b', async () => {
      await h.service.runPromptFreeUsageOp(async (deps) => {
        saveStarted.resolve()
        await releaseSave.promise
        return recordInactiveAntigravityUsageReadings(deps, hostTarget, [
          { accountId: 'b', originalCredentials: bOld, refreshedCredentials: bNew }
        ])
      }, 'parallel')
    })
    expect(renewal).not.toBeNull()
    await saveStarted.promise

    expect(await h.service.automaticSelectionBlock('terminal')).toBeNull()
    expect(await h.service.automaticSelectionBlock('chat')).toBe('busy')

    const selection = h.service.selectAccount('b', switched, {
      source: 'a',
      kind: 'terminal',
      prepare: async () => () => {}
    })
    expect(h.service.readSavedLogin('b', async () => 'duplicate')).toBeNull()

    releaseSave.resolve()
    await renewal
    const state = await selection

    expect(state.selectedAccountId).toBe('b')
    expect(h.getVault().accounts.find((a) => a.id === 'b')?.credentials).toBe(bNew)
    expect(h.getNative()).toBe(bNew)
    expect(switched).toHaveBeenCalledTimes(1)

    releaseC.resolve()
    await cRead
  })

  it('admits automatic terminal selection during a held listing while keeping queue order', async () => {
    const h = threeAccounts()
    const listStarted = Promise.withResolvers<void>()
    const releaseList = Promise.withResolvers<void>()
    const switched = vi.fn()

    vi.mocked(h.backend.read).mockImplementationOnce(async () => {
      listStarted.resolve()
      await releaseList.promise
      return parseAntigravityNativeCredential(h.getNative()!)
    })

    const listing = h.service.listAccounts()
    await listStarted.promise

    expect(await h.service.automaticSelectionBlock('terminal')).toBeNull()
    expect(await h.service.automaticSelectionBlock('chat')).toBe('busy')

    const selection = h.service.selectAccount('b', switched, {
      source: 'a',
      kind: 'terminal',
      prepare: async () => () => {}
    })
    await Promise.resolve()
    expect(h.backend.write).not.toHaveBeenCalled()

    releaseList.resolve()
    const [listed, selected] = await Promise.all([listing, selection])

    expect(listed.selectedAccountId).toBe('a')
    expect(selected.selectedAccountId).toBe('b')
    expect(h.getNative()).toBe(credential('b', 2))
    expect(switched).toHaveBeenCalledTimes(1)
  })

  it('lets a manual switch queued during prepare win over the automatic write', async () => {
    const h = threeAccounts()
    const autoSwitched = vi.fn()
    let manualSwitch: Promise<Awaited<ReturnType<typeof h.service.selectAccount>>> | undefined

    const autoSwitch = h.service.selectAccount('b', autoSwitched, {
      source: 'a',
      kind: 'terminal',
      prepare: async () => {
        manualSwitch = h.service.selectAccount('c')
        await Promise.resolve()
        return () => {}
      }
    })

    await expect(autoSwitch).rejects.toBeInstanceOf(AntigravitySelectionSuperseded)
    expect(autoSwitched).not.toHaveBeenCalled()

    const finalState = await manualSwitch!
    expect(finalState.selectedAccountId).toBe('c')
    expect(h.getVault().pendingAutomaticSelection).toBeUndefined()
    expect(h.getNative()).toBe(credential('c', 3))
  })

  it.each(['sign-in', 'reorder', 'removal'] as const)(
    'still blocks automatic selection while %s is held',
    async (kind) => {
      const h = threeAccounts()
      const started = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      vi.mocked(h.store.read).mockImplementationOnce(async () => {
        started.resolve()
        await release.promise
        return h.getVault()
      })

      const op =
        kind === 'sign-in'
          ? (() => {
              h.setNative(credential('d', 4))
              return h.service.addCurrentAccount()
            })()
          : kind === 'reorder'
            ? h.service.reorderAccounts(['c', 'b', 'a'])
            : h.service.removeAccount('c')

      await started.promise
      expect(await h.service.automaticSelectionBlock('terminal')).toBe('busy')
      expect(await h.service.automaticSelectionBlock('chat')).toBe('busy')

      const prepare = vi.fn(async () => () => {})
      await expect(
        h.service.selectAccount('b', undefined, { source: 'a', kind: 'terminal', prepare })
      ).rejects.toMatchObject({ busy: true })
      expect(prepare).not.toHaveBeenCalled()
      expect(h.backend.write).not.toHaveBeenCalled()

      release.resolve()
      await op
      expect(await h.service.automaticSelectionBlock('terminal')).toBeNull()
    }
  )

  it('still stops automatic selection on macOS keychain timeout', async () => {
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    try {
      const h = threeAccounts()
      vi.mocked(h.backend.automaticSelection!).mockResolvedValueOnce('timeout')
      expect(await h.service.automaticSelectionBlock('terminal')).toBe('busy')

      let sawBrief = false
      vi.mocked(h.backend.read).mockImplementationOnce(async () => {
        sawBrief = keychainAccessIsBrief()
        throw new AntigravityKeychainAccessError('antigravityKeychainUnanswered')
      })
      const prepare = vi.fn(async () => () => {})
      await expect(
        h.service.selectAccount('b', undefined, { source: 'a', kind: 'terminal', prepare })
      ).rejects.toBeInstanceOf(AntigravityKeychainAccessError)
      expect(sawBrief).toBe(true)
      expect(prepare).not.toHaveBeenCalled()
      expect(h.backend.write).not.toHaveBeenCalled()
      expect(h.getNative()).toBe(credential('a', 1))
      expect(await h.service.automaticSelectionBlock('terminal')).toBe('keychain')
    } finally {
      platform.mockRestore()
    }
  })
})

describe('unselected pending automatic selection reconciliation', () => {
  const oauthA = credential('a', 1)
  const oauthB = credential('b', 2)
  const oauthC = credential('c', 3)
  const twoAccounts = () => [
    savedAccount('a', 'a', 'consumer', oauthA),
    savedAccount('b', 'b', 'consumer', oauthB)
  ]

  it('recovers a pre-write crash when selectedAccountId is null and completes the switch', async () => {
    const h = createServiceHarness(
      { accounts: twoAccounts(), selectedAccountId: null, pendingAutomaticSelection: 'b' },
      oauthA
    )

    const state = await h.service.selectAccount('b', undefined, {
      source: 'a',
      prepare: async () => () => {}
    })

    expect(state.selectedAccountId).toBe('b')
    expect(h.getVault().selectedAccountId).toBe('b')
    expect(h.getVault().pendingAutomaticSelection).toBeUndefined()
    expect(h.getNative()).toBe(oauthB)
  })

  it('promotes a post-write crash when selectedAccountId is null and aborts a reverse switch', async () => {
    const h = createServiceHarness(
      { accounts: twoAccounts(), selectedAccountId: null, pendingAutomaticSelection: 'b' },
      oauthB
    )
    const prepare = vi.fn(async () => () => {})

    await expect(
      h.service.selectAccount('a', undefined, { source: 'b', prepare })
    ).rejects.toBeInstanceOf(AntigravitySelectionSuperseded)

    expect(prepare).not.toHaveBeenCalled()
    expect(h.backend.write).not.toHaveBeenCalled()
    expect(h.getVault().selectedAccountId).toBe('b')
    expect(h.getVault().pendingAutomaticSelection).toBeUndefined()
    expect(h.getNative()).toBe(oauthB)
  })

  it.each([
    ['signed-out native', null],
    ['unmatched native', oauthC]
  ] as const)(
    'fails closed on %s without clearing pendingAutomaticSelection',
    async (_, native) => {
      const h = createServiceHarness(
        { accounts: twoAccounts(), selectedAccountId: null, pendingAutomaticSelection: 'b' },
        native
      )
      const prepare = vi.fn(async () => () => {})

      await expect(
        h.service.selectAccount('b', undefined, { source: 'a', prepare })
      ).rejects.toBeInstanceOf(AntigravitySelectionSuperseded)

      expect(prepare).not.toHaveBeenCalled()
      expect(h.backend.write).not.toHaveBeenCalled()
      expect(h.getVault().selectedAccountId).toBeNull()
      expect(h.getVault().pendingAutomaticSelection).toBe('b')
    }
  )
})
