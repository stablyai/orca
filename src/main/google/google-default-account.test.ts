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
  readGoogleClient,
  removeGoogleAccount,
  resolveGoogleClient,
  resolveGoogleDefaultAccount,
  saveGoogleAccount,
  saveGoogleDefaultAccount,
  saveImportedGoogleClient
} = await import('./google-credential-store')
const { resolveGoogleAccount } = await import('./google-api-client')
const { GoogleConnect } = await import('./google-connect')
const { readGoogleStatus } = await import('../runtime/rpc/methods/google/google-status-read')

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
  it('takes the oldest on a host upgraded with several accounts and no default saved', async () => {
    await connect('new@gmail.com', 2_000)
    await connect('old@acme.com', 1_000)
    expect(await resolveGoogleAccount(undefined)).toBe('old@acme.com')
    // Kept once taken: the oldest signing in again (a newer connectedAt) doesn't move it.
    await connect('old@acme.com', 3_000)
    expect(await resolveGoogleAccount(undefined)).toBe('old@acme.com')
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

describe('the saved Google client', () => {
  const CLIENT = {
    clientId: 'team-client.apps.googleusercontent.com',
    clientSecret: 'client-secret',
    projectId: 'team-project',
    source: 'imported' as const,
    savedAt: 1_000
  }
  const statusRuntime = {
    parts: { bots: { records: { enabled: () => false, list: () => [] } } }
  }

  it('distinguishes an absent client from an unreadable or damaged file in status', async () => {
    const connect = new GoogleConnect()
    expect(await readGoogleClient()).toEqual({ value: null })
    expect(await resolveGoogleClient()).toBeNull()
    expect(await readGoogleStatus(connect, {}, statusRuntime, { kind: 'owner' })).toEqual({
      client: null,
      accounts: [],
      defaultAccount: null,
      bots: []
    })

    await saveImportedGoogleClient(CLIENT)
    expect(await readGoogleClient()).toEqual({ value: CLIENT })
    expect(await resolveGoogleClient()).toEqual(CLIENT)
    const savedStatus = await readGoogleStatus(connect, {}, statusRuntime, { kind: 'owner' })
    expect(savedStatus.client).toEqual({
      clientId: CLIENT.clientId,
      projectId: CLIENT.projectId,
      source: 'imported',
      savedAt: CLIENT.savedAt
    })
    expect(savedStatus.clientUnreadable).toBeUndefined()

    const path = join(home.dir, '.orca', 'google', 'client.enc')
    const foreignBytes = Buffer.from([0xff, 0x00, 0xfe])
    writeFileSync(path, foreignBytes)
    const decryptMessage =
      'Could not decrypt saved Google credential. Approve Keychain access or reconnect Google.'
    expect(await readGoogleClient()).toEqual({ unreadable: decryptMessage })
    expect(await resolveGoogleClient()).toBeNull()
    for (const check of [false, true]) {
      const unreadableStatus = await readGoogleStatus(connect, { check }, statusRuntime, {
        kind: 'owner'
      })
      expect(unreadableStatus.client).toBeNull()
      expect(unreadableStatus.clientUnreadable).toBe(decryptMessage)
    }
    const kept = readFileSync(path)
    expect(kept.length).toBe(foreignBytes.length)
    expect(kept.equals(foreignBytes)).toBe(true)

    writeFileSync(path, '{"clientId":')
    expect(await readGoogleClient()).toEqual({ unreadable: 'The saved file is damaged.' })
    expect(
      (await readGoogleStatus(connect, {}, statusRuntime, { kind: 'owner' })).clientUnreadable
    ).toBe('The saved file is damaged.')

    await saveImportedGoogleClient(CLIENT)
    const recovered = await readGoogleStatus(connect, {}, statusRuntime, { kind: 'owner' })
    expect(recovered.client?.clientId).toBe(CLIENT.clientId)
    expect(recovered.clientUnreadable).toBeUndefined()
  })
})
