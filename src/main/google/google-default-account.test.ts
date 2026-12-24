import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (actual) => ({
  ...(await actual<typeof os>()),
  homedir: () => home.dir
}))

const {
  removeGoogleAccount,
  resolveGoogleDefaultAccount,
  saveGoogleAccount,
  saveGoogleDefaultAccount
} = await import('./google-credential-store')
const {
  _resetRequireOsBackedCredentialProtectionForTests,
  setRequireOsBackedCredentialProtectionResolver
} = await import('../../shared/secure-storage/credential-protection-requirement')
const { _resetSecretStoreForTests, getSecretStore, hasSecretStore, setSecretStore } =
  await import('../../shared/secure-storage/secret-store')
const { resolveGoogleAccount } = await import('./google-api-client')

async function connect(email: string, connectedAt: number): Promise<void> {
  await saveGoogleAccount({
    email,
    client: { clientId: 'id', clientSecret: 'secret' },
    refreshToken: 'refresh',
    accessToken: 'access',
    expiresAt: connectedAt + 3_600_000,
    grantedScopes: [],
    status: 'connected',
    services: [],
    connectedAt
  })
}

beforeEach(() => {
  home.dir = mkdtempSync(join(tmpdir(), 'google-default-account-'))
})

afterEach(() => {
  rmSync(home.dir, { recursive: true, force: true })
})

describe('the Google account used without --account', () => {
  it('is none with no account, and the only account with one', async () => {
    expect(await resolveGoogleDefaultAccount()).toBeNull()
    await expect(resolveGoogleAccount(undefined)).rejects.toThrow('No Google account')
    await connect('work@acme.com', 1_000)
    expect(await resolveGoogleAccount(undefined)).toBe('work@acme.com')
  })

  it('takes the oldest on a host upgraded with several accounts and no default saved', async () => {
    await connect('new@gmail.com', 2_000)
    await connect('old@acme.com', 1_000)
    expect(await resolveGoogleAccount(undefined)).toBe('old@acme.com')
    // Kept once taken: the oldest signing in again (a newer connectedAt) doesn't move it.
    await connect('old@acme.com', 3_000)
    expect(await resolveGoogleAccount(undefined)).toBe('old@acme.com')
  })

  it('stays put when another account is added, and follows a pick', async () => {
    await connect('work@acme.com', 1_000)
    expect(await resolveGoogleDefaultAccount()).toBe('work@acme.com')
    await connect('me@gmail.com', 2_000)
    expect(await resolveGoogleAccount(undefined)).toBe('work@acme.com')
    expect(await saveGoogleDefaultAccount('ME@gmail.com')).toBe('me@gmail.com')
    expect(await resolveGoogleAccount(undefined)).toBe('me@gmail.com')
    expect(await resolveGoogleAccount('work@acme.com')).toBe('work@acme.com')
    await expect(saveGoogleDefaultAccount('gone@acme.com')).rejects.toThrow("isn't connected")
  })

  it('promotes the oldest account left when the default is removed', async () => {
    await connect('a@acme.com', 1_000)
    await connect('b@acme.com', 2_000)
    await connect('c@acme.com', 3_000)
    await saveGoogleDefaultAccount('b@acme.com')
    await removeGoogleAccount('b@acme.com')
    expect(await resolveGoogleAccount(undefined)).toBe('a@acme.com')
    await removeGoogleAccount('a@acme.com')
    expect(await resolveGoogleAccount(undefined)).toBe('c@acme.com')
    await removeGoogleAccount('c@acme.com')
    expect(await resolveGoogleDefaultAccount()).toBeNull()
  })

  it.each([
    // Bytes no secret store or plaintext read accepts, as when the Keychain is denied.
    ['cannot decrypt', Buffer.from([0xff, 0x00, 0xfe])],
    ['finds damaged', Buffer.from('{"email":')]
  ])('never swaps in another account for a saved default it %s', async (_, bytes) => {
    await connect('a@acme.com', 1_000)
    await connect('b@acme.com', 2_000)
    await saveGoogleDefaultAccount('b@acme.com')
    const path = join(home.dir, '.orca', 'google', 'default-account.enc')
    writeFileSync(path, bytes)
    await expect(resolveGoogleAccount(undefined)).rejects.toThrow(
      "Couldn't read this computer's default Google account"
    )
    expect(await resolveGoogleDefaultAccount()).toBeNull()
    expect(readFileSync(path)).toEqual(bytes)
    // Picking again in Settings replaces it.
    await saveGoogleDefaultAccount('a@acme.com')
    expect(await resolveGoogleAccount(undefined)).toBe('a@acme.com')
    writeFileSync(path, bytes)
    // With one account left there is nothing to mix up.
    await removeGoogleAccount('b@acme.com')
    expect(await resolveGoogleAccount(undefined)).toBe('a@acme.com')
  })

  it('reads remaining accounts when the default-repair write is refused by the requirement', async () => {
    const previous = hasSecretStore() ? getSecretStore() : null
    try {
      // Install the unavailable store before the fixtures so they save as readable plaintext;
      // the shared sealing store's prefix would make the saved default unparseable here and
      // the read would shortcut before ever attempting the repair.
      setSecretStore({
        isEncryptionAvailable: () => false,
        describeSealing: () => ({ kind: 'none', reason: 'no OS keyring' }),
        describeProtectionGap: () => 'no OS keyring',
        encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf-8'),
        decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8')
      })
      await connect('a@acme.com', 1_000)
      await connect('b@acme.com', 2_000)
      await saveGoogleDefaultAccount('b@acme.com')
      await removeGoogleAccount('b@acme.com')
      setRequireOsBackedCredentialProtectionResolver(() => true)
      // The email-only repair is refused, but the remaining account still resolves.
      await expect(resolveGoogleDefaultAccount()).resolves.toBe('a@acme.com')
      // An explicit pick is a credential save and stays refused.
      await expect(saveGoogleDefaultAccount('a@acme.com')).rejects.toThrow(
        'OS-backed protection is required'
      )
    } finally {
      _resetRequireOsBackedCredentialProtectionForTests()
      if (previous) {
        setSecretStore(previous)
      } else {
        _resetSecretStoreForTests()
      }
    }
  })

  it('keeps a default whose account file is damaged instead of promoting another', async () => {
    await connect('a@acme.com', 1_000)
    await connect('b@acme.com', 2_000)
    await saveGoogleDefaultAccount('b@acme.com')
    const accountFile = join(
      home.dir,
      '.orca',
      'google',
      'accounts',
      `${Buffer.from('b@acme.com').toString('base64url')}.enc`
    )
    writeFileSync(accountFile, '{"email":')
    expect(await resolveGoogleAccount(undefined)).toBe('b@acme.com')
  })
})
