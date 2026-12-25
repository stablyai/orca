import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setSecretStore } from '../../../shared/secure-storage/secret-store'
import { DeepLinkState } from '../../startup/deep-link-state'
import type { OrcaCloudSessionExchangeResponse } from '../cloud-session/profile-cloud-session-exchange'

const network = vi.hoisted(() => ({ fetch: vi.fn<typeof fetch>() }))
vi.mock('../../network/main-session-fetch', () => ({ mainSessionFetch: network.fetch }))

import { OrcaAccountService } from '../orca-account-service'
import { ensureActiveOrcaProfile } from '../profile-index-store'
import { readCloudSession, signInCloudSession } from '../cloud-session/profile-cloud-session-owner'
import { readFreshOrcaCloudSession } from '../cloud-session/profile-cloud-session-refresh'
import { initializeActiveTeamProfile } from './active-team-capabilities'
import { getOrcaCloudAuthConfig } from './profile-cloud-auth-config'
import { linkOrcaProfileToCloud } from './profile-cloud-index'

const ENDED = 'rtf_11111111-1111-4111-8111-111111111111'
const NOW = 1_800_000_000_000
const OTHER = 'rtf_22222222-2222-4222-8222-222222222222'

let userDataPath = ''
let profileId = ''
let tokens = 0
let live = new Set<string>()
let signInOf = new Map<string, string>()
let answers: ((path: string) => Response | Promise<void> | undefined) | undefined
const onAuthMutation = vi.fn()
const onSignInEnded = vi.fn()
const effects = () => onAuthMutation.mock.calls.length + onSignInEnded.mock.calls.length

function grant(signInId: string, lifeMs = 3_600_000): OrcaCloudSessionExchangeResponse {
  const refreshToken = `refresh-${++tokens}`
  signInOf.set(refreshToken, signInId)
  const payload = Buffer.from(JSON.stringify({ sid: signInId, n: tokens })).toString('base64url')
  return {
    accessToken: `h.${payload}.s`,
    refreshToken,
    expiresAt: NOW + lifeMs,
    organizations: [],
    capabilities: { flags: {}, refreshedAt: 1 },
    cloud: { userId: 'user-a', cloudProfileId: 'cp-a', email: 'a@example.test', linkedAt: 1 }
  }
}

function signIn(signInId: string, lifeMs?: number): void {
  live.add(signInId)
  const exchange = grant(signInId, lifeMs)
  signInCloudSession(profileId, userDataPath, exchange)
  linkOrcaProfileToCloud(profileId, exchange.cloud, userDataPath, exchange.capabilities)
}

/** The auth service's own rules: every token of an ended sign-in is refused. */
const auth: typeof fetch = async (input, init) => {
  const path = new URL(String(input)).pathname.split('/').at(-1) ?? ''
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  if (path === 'refresh') {
    const signInId = signInOf.get(JSON.parse(String(init?.body)).refreshToken) ?? ''
    const reply = live.has(signInId)
      ? json(200, grant(signInId))
      : json(401, { error: 'invalid_refresh_token' })
    return (await answers?.(path)) ?? reply
  }
  const scripted = await answers?.(path)
  const bearer = new Headers(init?.headers).get('authorization') ?? ''
  const { sid } = JSON.parse(Buffer.from(bearer.split('.')[1] ?? '', 'base64url').toString())
  return (
    scripted ??
    (live.has(sid)
      ? json(200, { cloud: grant(sid).cloud, organizations: [], capabilities: { flags: {} } })
      : json(401, { error: 'invalid_token' }))
  )
}

const requests = () =>
  network.fetch.mock.calls.map(([url]) => new URL(String(url)).pathname.split('/').at(-1))

function signedInAs(): string | null {
  const stored = readCloudSession(profileId, userDataPath)
  return stored.status === 'found' ? (signInOf.get(stored.session.refreshToken) ?? null) : null
}

let account: OrcaAccountService
/** The link as the browser sends it, through the parser, to the service every check shares. */
async function openLink(signInId: string): Promise<void> {
  const checks: Promise<void>[] = []
  new DeepLinkState().capture([`orca://account/ended/${signInId}`], (link) => {
    if (link.kind === 'sign-in-ended') {
      checks.push(account.signInEndedOnWeb(link.signInId))
    }
  })
  expect(checks).toHaveLength(1)
  await Promise.all(checks)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  vi.stubEnv('ORCA_CLOUD_API_URL', 'https://auth.example.test')
  vi.stubEnv('ORCA_CLOUD_CLIENT_ID', 'test')
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(value),
    decryptString: (cipher) => cipher.toString(),
    describeProtectionGap: () => null
  })
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-ended-sign-in-'))
  live = new Set()
  signInOf = new Map()
  answers = undefined
  const { profile } = ensureActiveOrcaProfile(userDataPath)
  profileId = profile.id
  initializeActiveTeamProfile(userDataPath, profile)
  account = new OrcaAccountService({
    openBrowser: async () => {},
    userDataPath: () => userDataPath,
    hooks: { onAuthMutation, onSignInEnded }
  })
  signIn(ENDED)
  network.fetch.mockReset().mockImplementation(auth)
  onAuthMutation.mockReset()
  onSignInEnded.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  rmSync(userDataPath, { recursive: true, force: true })
})

it('signs out the sign-in the web console ended', async () => {
  live.clear()
  await openLink(ENDED)
  expect(signedInAs()).toBeNull()
  expect(effects()).toBe(1)
})

it('never acts on a link alone: another sign-in is not asked about, and a live one stays', async () => {
  await openLink(OTHER)
  expect(requests()).toEqual([])
  await openLink(ENDED)
  expect(signedInAs()).toBe(ENDED)
  expect(effects()).toBe(0)
})

it('runs the account effects once when several checks see the same ending', async () => {
  live.clear()
  await Promise.all([
    account.refreshAuth({ notifyUnchanged: false }),
    openLink(ENDED),
    account.refreshAuth(),
    openLink(ENDED)
  ])
  expect(signedInAs()).toBeNull()
  expect(effects()).toBe(1)
})

it('still reports a refresh that went on to succeed for the next sign-in', async () => {
  live.clear()
  let answer = (): void => {}
  const held = new Promise<void>((resolve) => (answer = resolve))
  answers = () => {
    answers = undefined
    return held
  }
  const manual = account.refreshAuth()
  await vi.waitFor(() => expect(requests()).toEqual(['capabilities']))
  await openLink(ENDED)
  signIn(OTHER)
  answer()
  expect((await manual).status).toBe('refreshed')
  expect(onSignInEnded).toHaveBeenCalledTimes(1)
  expect(onAuthMutation).toHaveBeenCalledTimes(1)
})

it('runs them once when a team switch finds the same ending', async () => {
  live.clear()
  const [, switched] = await Promise.all([openLink(ENDED), account.selectOrg('org-1')])
  expect(switched.status).not.toBe('selected')
  expect(signedInAs()).toBeNull()
  // The invalidation told the windows, so the link runs only the effects that remain.
  expect(onSignInEnded).toHaveBeenCalledTimes(1)
  expect(onAuthMutation).not.toHaveBeenCalled()
})

it('handles the next sign-in ending minutes later', async () => {
  live.clear()
  await openLink(ENDED)
  signIn(OTHER)
  live.clear()
  await openLink(OTHER)
  expect(signedInAs()).toBeNull()
  expect(effects()).toBe(2)
})

it('keeps a sign-in made while the ended one was being checked', async () => {
  live.clear()
  answers = () => {
    answers = undefined
    signIn(OTHER)
    return undefined
  }
  await openLink(ENDED)
  expect(signedInAs()).toBe(OTHER)
  expect(effects()).toBe(0)
})

it('keeps a sign-in made while the ended one was being refused, even as it refreshes', async () => {
  live.clear()
  let refuse = (): void => {}
  const held = new Promise<void>((resolve) => (refuse = resolve))
  answers = (path) => (path === 'refresh' ? held : undefined)
  const link = openLink(ENDED)
  await vi.waitFor(() => expect(requests()).toEqual(['capabilities', 'refresh']))
  answers = undefined
  signIn(OTHER, 30_000)
  const replacement = account.refreshAuth({ notifyUnchanged: false })
  refuse()
  await Promise.all([link, replacement])
  expect(signedInAs()).toBe(OTHER)
  expect(onSignInEnded).not.toHaveBeenCalled()
})

it('takes only auth’s word: a proxy’s 401 is asked about no further', async () => {
  answers = (path) =>
    path === 'capabilities'
      ? new Response('<html>', { status: 401, headers: { 'content-type': 'text/html' } })
      : undefined
  await expect(openLink(ENDED)).rejects.toThrow()
  expect(signedInAs()).toBe(ENDED)
  expect(requests()).toEqual(['capabilities'])
})

it('stops at a refresh that auth accepts, which shows the sign-in is live', async () => {
  answers = (path) =>
    path === 'capabilities'
      ? new Response('{"error":"invalid_token"}', {
          status: 401,
          headers: { 'content-type': 'application/json' }
        })
      : undefined
  await openLink(ENDED)
  expect(signedInAs()).toBe(ENDED)
  expect(requests()).toEqual(['capabilities', 'refresh'])
  expect(effects()).toBe(0)
})

it('signs out when a token rotation was answered just before the sign-in ended', async () => {
  let deliver = (): void => {}
  const inFlight = new Promise<void>((resolve) => (deliver = resolve))
  signIn(ENDED, 30_000)
  answers = (path) => (path === 'refresh' ? inFlight : undefined)
  // Another feature's refresh, which has nothing further to ask.
  const auth = getOrcaCloudAuthConfig()
  const rotation = auth.configured
    ? readFreshOrcaCloudSession(auth.config, ensureActiveOrcaProfile(userDataPath), userDataPath)
    : null
  await vi.waitFor(() => expect(requests()).toEqual(['refresh']))
  live.clear()
  const link = openLink(ENDED)
  await vi.waitFor(() => expect(requests()).toEqual(['refresh', 'capabilities']))
  answers = undefined
  deliver()
  await Promise.all([rotation, link])
  expect(signedInAs()).toBeNull()
  expect(effects()).toBe(1)
})
