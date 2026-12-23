import { describe, expect, it, vi } from 'vitest'
import {
  AntigravitySelectionSuperseded,
  reconcilePendingAntigravitySelection
} from './native-account-selection-commit'
import { resolveAntigravityLogin } from './native-account-state'
import {
  AntigravityAccountService,
  type AntigravityCredentialBackend
} from './native-account-service'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount
} from './native-account-store'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import { parseAntigravityWindowsSnapshot } from './native-windows-token-decode'
import { credential, harness, refreshedWithoutIdToken } from './native-account-test-fixtures'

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

describe('guarded Antigravity GCP leave and pending reconciliation', () => {
  it('commits a guarded automatic switch away from a matching saved GCP login', async () => {
    const gcpA = makeCredential('gcp-a', 'gcp', { accessToken: 'gcp-token-1' })
    const oauthB = credential('oauth-b', 2)
    const h = createServiceHarness(
      {
        accounts: [
          savedAccount('a', 'gcp-a', 'gcp', gcpA),
          savedAccount('b', 'oauth-b', 'consumer', oauthB)
        ],
        selectedAccountId: 'a'
      },
      gcpA
    )
    const commit = vi.fn()
    const switched = vi.fn()

    const state = await h.service.selectAccount('b', switched, {
      source: 'a',
      prepare: async () => commit
    })

    expect(state.selectedAccountId).toBe('b')
    expect(h.getNative()).toBe(oauthB)
    expect(h.getVault().pendingAutomaticSelection).toBeUndefined()
    expect(commit).toHaveBeenCalledTimes(1)
    expect(switched).toHaveBeenCalledTimes(1)
  })

  it('commits a guarded switch from GCP to another GCP account including under the Windows lossless parser', async () => {
    const gcpA = JSON.stringify({
      AUTH_METHOD: 'gcp',
      token: { access_token: 'gcp-win-1', expiry: '2030-01-01T00:00:00Z' }
    })
    const gcpB = makeCredential('gcp-b', 'gcp', { accessToken: 'gcp-win-2' })
    const h = createServiceHarness(
      {
        accounts: [
          {
            id: 'a',
            email: null,
            subject: null,
            authMethod: 'gcp',
            credentials: gcpA,
            createdAt: 1,
            updatedAt: 1
          },
          savedAccount('b', 'gcp-b', 'gcp', gcpB)
        ],
        selectedAccountId: 'a'
      },
      gcpA
    )
    h.backend.parse = parseAntigravityWindowsSnapshot
    h.backend.read = vi.fn(async () =>
      h.getNative() ? parseAntigravityWindowsSnapshot(h.getNative()!) : null
    )
    const state = await h.service.selectAccount('b', undefined, {
      source: 'a',
      prepare: async () => () => {}
    })
    expect(state.selectedAccountId).toBe('b')
    expect(h.getNative()).toBe(gcpB)
  })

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

  it('leaves pendingAutomaticSelection intact on same-subject drift, unknown holder, or ambiguous holders', () => {
    const gcpA = makeCredential('gcp-a', 'gcp', { accessToken: 'gcp-token-1' })
    const gcpADrifted = makeCredential('gcp-a', 'gcp', { accessToken: 'gcp-token-drifted' })
    const oauthB = credential('oauth-b', 2)
    const oauthC = credential('oauth-c', 3)

    // Same subject, changed GCP login contents.
    const driftedVault: AntigravityAccountVault = {
      accounts: [
        savedAccount('a', 'gcp-a', 'gcp', gcpA),
        savedAccount('b', 'oauth-b', 'consumer', oauthB)
      ],
      selectedAccountId: 'a',
      pendingAutomaticSelection: 'b'
    }
    expect(
      reconcilePendingAntigravitySelection(
        driftedVault,
        parseAntigravityNativeCredential(gcpADrifted),
        reconcileDeps
      )
    ).toBe(false)
    expect(driftedVault.pendingAutomaticSelection).toBe('b')
    expect(driftedVault.selectedAccountId).toBe('a')

    // Unknown third saved account holder.
    const unknownVault: AntigravityAccountVault = {
      accounts: [
        savedAccount('a', 'gcp-a', 'gcp', gcpA),
        savedAccount('b', 'oauth-b', 'consumer', oauthB),
        savedAccount('c', 'oauth-c', 'consumer', oauthC)
      ],
      selectedAccountId: 'a',
      pendingAutomaticSelection: 'b'
    }
    expect(
      reconcilePendingAntigravitySelection(
        unknownVault,
        parseAntigravityNativeCredential(oauthC),
        reconcileDeps
      )
    ).toBe(false)
    expect(unknownVault.pendingAutomaticSelection).toBe('b')

    // Ambiguous: both selectedAccountId and pendingAutomaticSelection match current.
    const ambiguousVault: AntigravityAccountVault = {
      accounts: [savedAccount('a', 'gcp-a', 'gcp', gcpA), savedAccount('b', 'gcp-a', 'gcp', gcpA)],
      selectedAccountId: 'a',
      pendingAutomaticSelection: 'b'
    }
    expect(
      reconcilePendingAntigravitySelection(
        ambiguousVault,
        parseAntigravityNativeCredential(gcpA),
        reconcileDeps
      )
    ).toBe(false)
    expect(ambiguousVault.pendingAutomaticSelection).toBe('b')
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
