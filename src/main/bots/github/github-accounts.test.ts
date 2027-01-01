// GitHub takes each renewal once: a second use, or a new pair that isn't kept, signs the bot out.
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '#shared/secure-storage/secret-store'
import { askGitHubDeviceCode, askGitHubTokens } from './github-account-client'
import { GitHubAccounts } from './github-accounts'

const HOUR = 60 * 60_000
const flip = (data: Buffer) => Buffer.from(data.map((byte) => byte ^ 0x5a))

/** GitHub as its documents describe it: a code the person confirms, and pairs that renew once. */
function pretendGitHub(now: () => number) {
  const live = new Map<string, number>()
  let renewable = ''
  let made = 0
  const state = { confirmed: false, down: false, renewals: 0 }
  const pair = () => {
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
  const path = join(dir, 'accounts.enc')
  const code = await askGitHubDeviceCode(http)
  expect(await askGitHubTokens(http, code.deviceCode)).toEqual({ kind: 'pending' })
  github.state.confirmed = true
  const answer = await askGitHubTokens(http, code.deviceCode)
  if (answer.kind !== 'tokens') {
    throw new Error('no tokens')
  }
  await new GitHubAccounts(path, http).connect(
    'scout',
    { userId: '42', login: 'acme-bot' },
    answer.tokens
  )
  // A new one, as after Orca starts again.
  return { github, path, accounts: new GitHubAccounts(path, http) }
}

it('renews once for bots that ask together, and keeps the new pair sealed', async () => {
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
