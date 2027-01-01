// GitHub takes each renewal once: a second use, or a new pair that isn't kept, signs the bot out.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '#shared/secure-storage/secret-store'
import { askGitHubDeviceCode, askGitHubTokens } from './github-account-client'
import { GitHubAccountConnects } from './github-account-connect'
import { GitHubAccounts } from './github-accounts'

const HOUR = 60 * 60_000
const flip = (data: Buffer) => Buffer.from(data.map((byte) => byte ^ 0x5a))

/** GitHub as its documents describe it: a code the person confirms, and pairs that renew once. */
function pretendGitHub(now: () => number) {
  const live = new Map<string, number>()
  let renewable = ''
  let made = 0
  const state = { confirmed: false, down: false, loseRenewal: false, renewals: 0 }
  const pair = () => {
    // A new pair ends the old one at once.
    live.clear()
    made += 1
    renewable = `renew-${made}`
    live.set(`token-${made}`, now() + 8 * HOUR)
    return { access_token: `token-${made}`, expires_in: 8 * 3600, refresh_token: renewable }
  }
  const answer = (url: string, init: RequestInit): object | null => {
    if (url === 'https://api.github.com/user') {
      const token = new Headers(init.headers).get('authorization')?.slice('Bearer '.length) ?? ''
      return (live.get(token) ?? 0) > now() ? { login: 'acme-bot', id: 42 } : null
    }
    const sent = JSON.parse(String(init.body))
    if (url.endsWith('/device/code')) {
      return {
        device_code: 'device',
        user_code: 'ABCD-1234',
        verification_uri: 'https://github.com/login/device',
        expires_in: 900,
        interval: 5
      }
    }
    if (sent.grant_type === 'refresh_token') {
      state.renewals += 1
      return sent.refresh_token === renewable ? pair() : { error: 'bad_refresh_token' }
    }
    return state.confirmed ? pair() : { error: 'authorization_pending' }
  }
  const fetch = async (url: string, init: RequestInit) => {
    if (state.down) {
      throw new Error('offline')
    }
    const body = answer(url, init)
    if (state.loseRenewal && String(init.body).includes('"refresh_token"')) {
      throw new Error('the answer was lost')
    }
    return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 401 })
  }
  return { state, fetch, revoke: () => live.clear() }
}

let dir: string
let time: number
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'github-accounts-'))
  time = 1_000_000
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    encryptString: (text) => flip(Buffer.from(text)),
    decryptString: (sealed) => flip(sealed).toString()
  })
})
afterEach(async () => {
  _resetSecretStoreForTests()
  await rm(dir, { recursive: true, force: true })
})

async function connected() {
  const github = pretendGitHub(() => time)
  const http = { fetch: github.fetch, clientId: 'pretend', now: () => time }
  const path = join(dir, 'scout.enc')
  const code = await askGitHubDeviceCode(http)
  expect(await askGitHubTokens(http, code.deviceCode)).toEqual({ kind: 'pending' })
  github.state.confirmed = true
  const answer = await askGitHubTokens(http, code.deviceCode)
  if (answer.kind !== 'tokens') {
    throw new Error('no tokens')
  }
  await new GitHubAccounts(http, dir).connect(
    'scout',
    { userId: '42', login: 'acme-bot' },
    answer.tokens,
    () => true
  )
  // A new one, as after Orca starts again.
  return { github, path, accounts: new GitHubAccounts(http, dir) }
}

it('renews once for commands that ask together, and keeps the new pair sealed', async () => {
  const { github, path, accounts } = await connected()
  expect(await accounts.signIn('scout')).toMatchObject({ kind: 'signed-in', token: 'token-1' })
  time += 8 * HOUR
  const asked = await Promise.all([1, 2, 3].map(() => accounts.signIn('scout')))
  expect(asked.map((one) => one?.kind === 'signed-in' && one.token)).toEqual(
    Array(3).fill('token-2')
  )
  expect(github.state.renewals).toBe(1)
  expect((await readFile(path)).toString()).not.toContain('token-')
  time += 8 * HOUR
  expect(await accounts.signIn('scout')).toMatchObject({ kind: 'signed-in', token: 'token-3' })
})

it('stops an account only when GitHub says so, never because GitHub is away', async () => {
  const { github, accounts } = await connected()
  time += 9 * HOUR
  github.state.down = true
  expect(await accounts.signIn('scout')).toEqual({ kind: 'unreachable', login: 'acme-bot' })
  github.state.down = false
  expect(await accounts.signIn('scout')).toMatchObject({ kind: 'signed-in', token: 'token-2' })
  time += HOUR
  github.state.down = true
  expect(await accounts.signIn('scout')).toMatchObject({ kind: 'signed-in', token: 'token-2' })
  github.state.down = false
  github.revoke()
  expect(await accounts.signIn('scout')).toEqual({ kind: 'stopped', login: 'acme-bot' })
  expect((await accounts.byBot()).get('scout')?.stopped).toBe(true)
  expect(await accounts.signIn('ranger')).toBeNull()
})

it('never hands out a token that a renewal without an answer has ended', async () => {
  const { github, accounts } = await connected()
  time += 8 * HOUR - 5 * 60_000
  github.state.loseRenewal = true
  expect(await accounts.signIn('scout')).toEqual({ kind: 'stopped', login: 'acme-bot' })
})

it('connects nothing once the account was taken off, the bot deleted, Orca signed out or nobody said yes', async () => {
  const { github, accounts } = await connected()
  const http = { fetch: github.fetch, clientId: 'pretend', now: () => time }
  let mayConnect = true
  const connects = new GitHubAccountConnects(http, accounts, () => mayConnect)
  const signedIn = async () => {
    const { connectId } = await connects.start('ranger')
    time += 6_000
    expect(await connects.state(connectId)).toEqual({ kind: 'signed-in', login: 'acme-bot' })
    return connectId
  }
  // One that can't be read is only its own bot's, and connecting that bot again mends it.
  await writeFile(join(dir, 'ranger.enc'), Buffer.from([0, 1, 2]))
  expect((await accounts.byBot()).get('ranger')).toBeNull()
  expect((await accounts.byBot()).get('scout')?.login).toBe('acme-bot')
  const yes = await signedIn()
  expect(await connects.use(yes)).toEqual({ connected: true })
  // Looked up after a lost answer.
  expect(await connects.state(yes)).toEqual({ kind: 'connected' })
  expect([...(await accounts.byBot()).keys()].sort()).toEqual(['ranger', 'scout'])
  connects.drop('ranger')
  await accounts.disconnect('ranger')

  // A late yes to taking another account off leaves the one that replaced it.
  await accounts.disconnect('scout', 'old-bot')
  expect((await accounts.byBot()).get('scout')?.login).toBe('acme-bot')

  const expired = { connected: false, reason: 'expired' }
  const off = await signedIn()
  connects.drop('ranger')
  expect(await connects.use(off)).toEqual(expired)

  const out = await signedIn()
  connects.drop()
  expect(await connects.use(out)).toEqual(expired)

  const deleted = await signedIn()
  mayConnect = false
  expect(await connects.use(deleted)).toEqual(expired)
  mayConnect = true

  const forgotten = await signedIn()
  time += HOUR
  expect(await connects.use(forgotten)).toEqual(expired)

  const starting = connects.start('ranger')
  connects.drop('ranger')
  await expect(starting).rejects.toThrow()

  // Taken off while it is being saved.
  const saving = connects.use(await signedIn())
  connects.drop('ranger')
  await accounts.disconnect('ranger')
  expect(await saving).toEqual(expired)
  expect((await accounts.byBot()).has('ranger')).toBe(false)
})
