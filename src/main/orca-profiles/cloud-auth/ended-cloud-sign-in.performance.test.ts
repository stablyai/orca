import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import type * as ProfileStoragePaths from '../profile-storage-paths'
import type { OrcaCloudSessionExchangeResponse } from '../cloud-session/profile-cloud-session-exchange'

const network = vi.hoisted(() => ({ fetch: vi.fn<typeof fetch>() }))
vi.mock('../../network/main-session-fetch', () => ({ mainSessionFetch: network.fetch }))

const desktop = vi.hoisted(() => ({
  root: '',
  sends: [0, 0],
  effects: { relay: 0, connector: 0, bots: 0, hosts: 0, paired: 0 }
}))
vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () =>
      desktop.sends.map((_, i) => ({
        isDestroyed: () => false,
        webContents: { send: () => desktop.sends[i]++ }
      }))
  }
}))
vi.mock('../profile-storage-paths', async (original) => ({
  ...(await original<typeof ProfileStoragePaths>()),
  getProfileUserDataPath: () => desktop.root
}))
vi.mock('../../startup/main-process-state', () => ({
  mainProcessState: {
    activeOrcaProfile: null,
    core: { runtime: null, relayHost: { accountChanged: () => desktop.effects.relay++ } }
  }
}))
vi.mock('../../startup/cloud-startup/cloud-lifecycle', () => ({
  mainProcessConnectorCloud: () => ({ accountChanged: () => desktop.effects.connector++ }),
  refreshSharedBotHosts: () => desktop.effects.hosts++
}))
vi.mock('../../core-desktop/bot-subsystems-demand', () => ({
  demandBotSubsystemsIfSignedIn: () => desktop.effects.bots++
}))
vi.mock(
  '../../ipc/runtime-environments/connections/runtime-environment-request-connections',
  () => ({
    redeclarePairedDesktopAccounts: () => desktop.effects.paired++
  })
)
vi.mock('../../bots/bot-account-switch-blocker', () => ({
  botAccountSwitchBlocker: () => undefined
}))
vi.mock('./team-policy-refresh', () => ({ scheduleTeamPolicyRefresh: () => () => {} }))

import { ensureActiveOrcaProfile } from '../profile-index-store'
import {
  commitCloudSessionRotation,
  readCloudSession,
  sessionFromExchange,
  signInCloudSession,
  takeCloudSessionTicket
} from '../cloud-session/profile-cloud-session-owner'
import {
  getOrcaCloudSessionPath,
  MAX_MEMORY_CLOUD_SESSIONS
} from '../cloud-session/profile-cloud-session-store'
import { onOrcaCloudSessionInvalidated } from '../cloud-session/profile-cloud-session-invalidation'
import { initializeActiveTeamProfile } from './active-team-capabilities'
import { confirmCloudSignInEnded } from './ended-cloud-sign-in'
import { linkOrcaProfileToCloud } from './profile-cloud-index'

// Guards the web sign-out link (stablyai/orca#81716): any page can open it, any number of times, so
// until auth refuses the sign-in it may not read the session file or retry a failed save.

const NAMED = 'rtf_11111111-1111-4111-8111-111111111111'
const json = { 'content-type': 'application/json' }
const cloud = { userId: 'user-a', cloudProfileId: 'cp-a', email: 'a@example.test', linkedAt: 1 }

let userDataPath = ''
let profileId = ''
let sealed = true

const OTHER = 'rtf_22222222-2222-4222-8222-222222222222'

function exchange(refreshToken: string, sid = OTHER): OrcaCloudSessionExchangeResponse {
  const payload = JSON.stringify({ sid })
  return {
    accessToken: `h.${Buffer.from(payload).toString('base64url')}.s`,
    refreshToken,
    expiresAt: 4_000_000_000_000,
    organizations: [],
    capabilities: { flags: {}, refreshedAt: 1 },
    cloud
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 })
  vi.stubEnv('ORCA_CLOUD_API_URL', 'https://auth.example.test')
  vi.stubEnv('ORCA_CLOUD_CLIENT_ID', 'test')
  sealed = true
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (value) => {
      if (!sealed) {
        throw new Error('locked')
      }
      return Buffer.from(value)
    },
    decryptString: (cipher) => cipher.toString(),
    describeProtectionGap: () => null
  })
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-ended-sign-in-io-'))
  desktop.root = userDataPath
  const { profile } = ensureActiveOrcaProfile(userDataPath)
  profileId = profile.id
  initializeActiveTeamProfile(userDataPath, profile)
  signInCloudSession(profileId, userDataPath, exchange('first'))
  linkOrcaProfileToCloud(profileId, cloud, userDataPath)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  rmSync(userDataPath, { recursive: true, force: true })
})

const answers = {
  live: async () =>
    new Response(JSON.stringify({ cloud, organizations: [], capabilities: { flags: {} } })),
  offline: async () => {
    throw new TypeError('fetch failed')
  }
}

it.each([
  ['another sign-in', NAMED, 'live', 0],
  ['this sign-in, live', OTHER, 'live', 1],
  ['this sign-in, offline', OTHER, 'offline', 1]
] as const)(
  'reads nothing for %s once its session has left memory',
  async (_, id, answer, asked) => {
    network.fetch.mockReset().mockImplementation(answers[answer])
    const io = countIo()
    try {
      await expectIoAtScale(
        (size) => {
          for (let i = 0; i < size; i++) {
            signInCloudSession(`other-${i}`, userDataPath, exchange(`other-${i}`))
          }
        },
        () => confirmCloudSignInEnded(userDataPath, id).catch(() => undefined),
        { n: MAX_MEMORY_CLOUD_SESSIONS, ceiling: { fs: 0, rpc: 0, sql: 0 }, io }
      )
      // The same state does cost an ordinary read.
      const before = io.read()
      readCloudSession(profileId, userDataPath)
      expect(io.delta(before).fs).toBe(2)
    } finally {
      io.restore()
    }
    expect(network.fetch).toHaveBeenCalledTimes(asked * 2)
  }
)

const saved = () => existsSync(getOrcaCloudSessionPath(profileId, userDataPath))

/** A failed save removes the file, and the next ordinary read writes it again. */
function rotateWithoutSaving(from: string, signInId: string): void {
  const spent = sessionFromExchange(exchange(from, signInId))
  const ticket = takeCloudSessionTicket(profileId, userDataPath)
  const next = exchange(`${from}-next`, signInId)
  sealed = false
  commitCloudSessionRotation(profileId, userDataPath, ticket, spent, next)
  sealed = true
}

it.each([
  ['another sign-in', NAMED, 'live'],
  ['this sign-in, live', OTHER, 'live'],
  ['this sign-in, offline', OTHER, 'offline']
] as const)('does not retry a failed save for %s', async (_, id, answer) => {
  network.fetch.mockReset().mockImplementation(answers[answer])
  rotateWithoutSaving('first', OTHER)
  await confirmCloudSignInEnded(userDataPath, id).catch(() => undefined)
  expect(saved()).toBe(false)
  readCloudSession(profileId, userDataPath)
  expect(saved()).toBe(true)
})

it('leaves the next sign-in’s unsaved session alone when the old one is refused late', async () => {
  let refuse = (): void => {}
  const held = new Promise<void>((resolve) => (refuse = resolve))
  network.fetch.mockReset().mockImplementation(async () => {
    await held
    return new Response('{"error":"invalid_token"}', { status: 401, headers: json })
  })
  const check = confirmCloudSignInEnded(userDataPath, OTHER)
  signInCloudSession(profileId, userDataPath, exchange('replacement', NAMED))
  rotateWithoutSaving('replacement', NAMED)
  const io = countIo()
  try {
    const before = io.read()
    refuse()
    await check
    expect(io.delta(before).fs).toBe(0)
  } finally {
    io.restore()
  }
  expect(saved()).toBe(false)
  expect(network.fetch).toHaveBeenCalledTimes(1)
  readCloudSession(profileId, userDataPath)
  expect(saved()).toBe(true)
})

it('tells each window once, and each account effect once, when a sign-in ends', async () => {
  network.fetch
    .mockReset()
    .mockImplementation(async (url) =>
      String(url).endsWith('/refresh')
        ? new Response('{"error":"invalid_refresh_token"}', { status: 401, headers: json })
        : new Response('{"error":"invalid_token"}', { status: 401, headers: json })
    )
  const { createDesktopOrcaAccountService } =
    await import('../../startup/desktop-orca-account-service')
  const { broadcastOrcaProfileAuthStatusChanged } =
    await import('../../ipc/profiles/orca-profile-auth-status-broadcast')
  // As registerOrcaProfileHandlers does for every window.
  const stop = onOrcaCloudSessionInvalidated(broadcastOrcaProfileAuthStatusChanged)
  const account = createDesktopOrcaAccountService(async () => {})
  try {
    await account.signInEndedOnWeb(OTHER)
  } finally {
    stop()
  }
  expect(desktop.sends).toEqual([1, 1])
  expect(desktop.effects).toEqual({ relay: 1, connector: 1, bots: 1, hosts: 1, paired: 1 })
})
