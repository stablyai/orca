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
  listGoogleAccounts,
  readGoogleAccount,
  removeGoogleAccount,
  resolveGoogleDefaultAccount,
  saveGoogleAccount,
  saveGoogleDefaultAccount
} = await import('./google-credential-store')
const { readStoredCredentialToken, writeEncryptedCredential } =
  await import('../credentials/integration-credential-file')
const { resolveGoogleAccount } = await import('./google-api-client')
const { GoogleConnect } = await import('./google-connect')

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
  it('lets a teammate view shared Google status without repairing the owner’s credentials', async () => {
    const { OrcaRuntimeService } = await import('../runtime/orca-runtime')
    const { RpcDispatcher } = await import('../runtime/rpc/dispatcher')
    const { GOOGLE_METHODS } = await import('../runtime/rpc/methods/google/google')
    const { installGoogleConnect } = await import('./google-connect-slot')
    const { makeTestBot } = await import('../bots/core/bot.test-fixture')
    const { partialRuntimeStore } =
      await import('../runtime/construction/test-context/runtime-store-partial-fixture')
    const bot = makeTestBot({ id: 'shared-bot', google: true })
    const runtime = new OrcaRuntimeService(partialRuntimeStore({ getBots: () => [bot] }))
    const dispatcher = new RpcDispatcher({ runtime, methods: GOOGLE_METHODS })
    const email = 'reader@gmail.com'
    await saveGoogleAccount({
      email,
      client: { clientId: 'id', clientSecret: 'secret' },
      refreshToken: 'refresh',
      accessToken: 'access',
      expiresAt: 3_600_000,
      grantedScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      choices: ['gmail-readonly'],
      status: 'connected',
      services: [],
      connectedAt: 1_000
    })
    installGoogleConnect(
      new GoogleConnect({ now: () => 2_000, http: async () => new Response('{}') })
    )
    try {
      for (const check of [false, true]) {
        const response = await dispatcher.dispatch(
          { id: 'r', authToken: '', method: 'google.status', params: { check } },
          {
            callerScope: {
              kind: 'bot-share',
              botId: bot.id,
              accountId: 'teammate',
              workspaceTier: true
            },
            pairedDeviceId: 'share-device',
            clientKind: 'runtime',
            caller: { kind: 'paired-device', deviceId: 'share-device' }
          }
        )
        expect(response.ok).toBe(true)
        expect((await readGoogleAccount(email))?.services).toEqual([])
      }
      const owner = await dispatcher.dispatch({
        id: 'owner',
        authToken: '',
        method: 'google.status',
        params: {}
      })
      expect(owner.ok).toBe(true)
      expect((await readGoogleAccount(email))?.services).toEqual([
        { service: 'gmail', state: 'ready' }
      ])
    } finally {
      installGoogleConnect(null)
    }
  })

  it('restores missing Gmail readiness after an older host saves the account', async () => {
    const email = 'reader@gmail.com'
    const path = join(
      home.dir,
      '.orca',
      'google',
      'accounts',
      `${Buffer.from(email).toString('base64url')}.enc`
    )
    await saveGoogleAccount({
      email,
      client: { clientId: 'id', clientSecret: 'secret' },
      refreshToken: 'refresh',
      accessToken: 'access',
      expiresAt: 3600000,
      grantedScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      choices: ['gmail-readonly', 'calendar'],
      status: 'connected',
      services: [{ service: 'calendar', state: 'ready' }],
      connectedAt: 1000
    })
    const stored = JSON.parse((await readStoredCredentialToken('Google', readFileSync(path)))!)
    delete stored.gmailReadOnly
    await writeEncryptedCredential('Google', path, JSON.stringify(stored))
    let reachable = true
    const connector = new GoogleConnect({
      now: () => 2000,
      http: async () => {
        if (!reachable) {
          throw new Error('offline')
        }
        return new Response('{}')
      }
    })
    await connector.accounts({ recoverMissingGmail: true, only: () => false })
    expect((await readGoogleAccount(email))?.services).toEqual([
      { service: 'calendar', state: 'ready' }
    ])
    reachable = false
    await connector.accounts({ recoverMissingGmail: true, only: (value) => value === email })
    expect((await readGoogleAccount(email))?.services).toEqual([
      { service: 'calendar', state: 'ready' }
    ])
    reachable = true
    await connector.accounts({ recoverMissingGmail: true, only: (value) => value === email })
    expect((await readGoogleAccount(email))?.services).toEqual([
      { service: 'calendar', state: 'ready' },
      { service: 'gmail', state: 'ready' }
    ])
    reachable = false
    await connector.accounts({ recoverMissingGmail: true, only: (value) => value === email })
    expect((await readGoogleAccount(email))?.services).toEqual([
      { service: 'calendar', state: 'ready' },
      { service: 'gmail', state: 'ready' }
    ])
  })

  it('keeps an account change that happens while restoring Gmail readiness', async () => {
    const email = 'reader@gmail.com'
    const record = {
      email,
      client: { clientId: 'id', clientSecret: 'secret' },
      refreshToken: 'refresh',
      accessToken: 'access',
      expiresAt: 3600000,
      grantedScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      choices: ['gmail-readonly' as const],
      status: 'connected' as const,
      services: [],
      connectedAt: 1000
    }
    await saveGoogleAccount(record)
    const connector = new GoogleConnect({
      now: () => 2000,
      http: async () => {
        await saveGoogleAccount({
          ...record,
          status: 'reconnect',
          reason: 'Grant ended',
          refreshToken: null,
          accessToken: null
        })
        return new Response('{}')
      }
    })
    await connector.accounts({ recoverMissingGmail: true })
    expect(await readGoogleAccount(email)).toMatchObject({
      status: 'reconnect',
      reason: 'Grant ended',
      refreshToken: null,
      services: []
    })
  })

  it('keeps a read-only account usable after an older host rewrites its credentials', async () => {
    const email = 'reader@gmail.com'
    const path = join(
      home.dir,
      '.orca',
      'google',
      'accounts',
      `${Buffer.from(email).toString('base64url')}.enc`
    )
    const record = {
      email,
      client: { clientId: 'id', clientSecret: 'secret' },
      refreshToken: 'refresh',
      accessToken: 'access',
      expiresAt: 3_600_000,
      grantedScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      choices: ['gmail-readonly' as const, 'calendar' as const],
      status: 'connected' as const,
      services: [],
      connectedAt: 1_000
    }
    await saveGoogleAccount(record)
    const stored = JSON.parse((await readStoredCredentialToken('Google', readFileSync(path)))!)
    expect(stored.choices).toEqual(['calendar'])
    expect(stored.gmailReadOnly).toBe(true)
    expect(await readGoogleAccount(email)).toEqual(record)
    expect(await listGoogleAccounts()).toEqual([{ email, record }])

    delete stored.gmailReadOnly
    await writeEncryptedCredential('Google', path, JSON.stringify(stored))
    expect(await readGoogleAccount(email)).toEqual(record)

    await saveGoogleAccount({ ...record, grantedScopes: [] })
    expect((await readGoogleAccount(email))?.choices).toEqual(['gmail-readonly', 'calendar'])
  })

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
