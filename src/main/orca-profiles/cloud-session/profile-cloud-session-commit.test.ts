import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore, type SecretSealing } from '../../../shared/secure-storage/secret-store'
import {
  _resetRequireOsBackedCredentialProtectionForTests,
  setRequireOsBackedCredentialProtectionResolver
} from '../../../shared/secure-storage/credential-protection-requirement'
import type { OrcaCloudAuthConfig } from '../cloud-auth/profile-cloud-auth-config'
import type { OrcaCloudSessionExchangeResponse } from './profile-cloud-session-exchange'
import type { ActiveOrcaProfileState } from '../profile-index-store'
import { refreshOrcaCloudCapabilities } from '../cloud-auth/profile-cloud-client'
import type * as ProfileCloudClient from '../cloud-auth/profile-cloud-client'
import type * as ArtifactCloudCleanup from '../cloud-auth/profile-artifact-cloud-cleanup'

const { client, cleanup } = vi.hoisted(() => ({
  client: {
    revokeOrcaCloudSession: vi.fn(
      async (_config: unknown, _session: { refreshToken: string }) => {}
    )
  },
  // Linking writes the profile index between these two cleanup steps.
  cleanup: { failBeforeIndex: false, failAfterIndex: false }
}))

const left = vi.hoisted(() =>
  vi.fn(
    async (
      _path: string,
      _config: unknown,
      _account: { userId: string } | undefined,
      _session: { refreshToken: string }
    ) => {}
  )
)
vi.mock('../../phone-account-access/leave-account', () => ({ leaveAccount: left }))
vi.mock('../cloud-auth/profile-cloud-client', async (importOriginal) => ({
  ...(await importOriginal<typeof ProfileCloudClient>()),
  revokeOrcaCloudSession: client.revokeOrcaCloudSession
}))
vi.mock('../cloud-auth/profile-artifact-cloud-cleanup', async (importOriginal) => {
  const real = await importOriginal<typeof ArtifactCloudCleanup>()
  const failing = (when: 'failBeforeIndex' | 'failAfterIndex') => () => {
    if (cleanup[when]) {
      throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })
    }
  }
  return {
    ...real,
    prepareArtifactCloudCleanup: (...args: Parameters<typeof real.prepareArtifactCloudCleanup>) => {
      failing('failBeforeIndex')()
      real.prepareArtifactCloudCleanup(...args)
    },
    commitArtifactCloudCleanup: (...args: Parameters<typeof real.commitArtifactCloudCleanup>) => {
      failing('failAfterIndex')()
      real.commitArtifactCloudCleanup(...args)
    }
  }
})

import { commitExchangedCloudSession } from './profile-cloud-session-commit'
import {
  beginCloudConnectAttempt,
  supersedeCloudConnectAttempts
} from '../cloud-auth/profile-cloud-connect-attempts'
import { linkOrcaProfileToCloud } from '../cloud-auth/profile-cloud-index'
import { agentCliPolicy } from '../../../shared/updater/agent-cli-update-mode'
import { decodeStoredOrcaCloudSession } from './profile-cloud-session-codec'
import {
  readCloudSession,
  signInCloudSession,
  takeCloudSessionTicket,
  commitCloudSessionCapabilities,
  commitCloudSessionRotation,
  signOutRevokedCloudSession,
  sessionFromExchange
} from './profile-cloud-session-owner'
import { readFreshOrcaCloudSession } from './profile-cloud-session-refresh'
import { onOrcaCloudSessionInvalidated } from './profile-cloud-session-invalidation'
import {
  getOrcaCloudSessionPath,
  readStoredTeamPolicySession,
  saveOrcaCloudSession
} from './profile-cloud-session-store'
import {
  initializeActiveTeamProfile,
  isTeamFeatureBlocked,
  observeActiveTeamSession
} from '../cloud-auth/active-team-capabilities'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import { getOrcaProfileIndexPath } from '../profile-storage-paths'
import { ensureActiveOrcaProfile, readProfileIndex } from '../profile-index-store'
import {
  getCurrentOrcaProfileAuthStatus,
  signOutCurrentOrcaProfile
} from '../cloud-auth/profile-cloud-service'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: revoke is mocked; nothing reads an endpoint.
const config = {} as OrcaCloudAuthConfig

function exchangeFor(userId: string, refreshToken: string): OrcaCloudSessionExchangeResponse {
  return {
    accessToken: `access-${refreshToken}`,
    refreshToken,
    // Far future: these tests never refresh.
    expiresAt: 4_000_000_000_000,
    organizations: [],
    capabilities: { flags: {}, refreshedAt: 1 },
    cloud: { userId, cloudProfileId: `cp-${userId}`, email: `${userId}@example.test`, linkedAt: 1 }
  }
}

function installSealing(sealing: SecretSealing, available = sealing.kind !== 'none'): void {
  setSecretStore({
    isEncryptionAvailable: () => available,
    encryptString: (value) => Buffer.from(`sealed:${value}`),
    decryptString: (cipher) => cipher.toString().slice('sealed:'.length),
    describeProtectionGap: () => null,
    describeSealing: () => sealing
  })
}

let userDataPath = ''
let profileId = ''

function commit(
  exchange: OrcaCloudSessionExchangeResponse,
  guards: Parameters<typeof commitExchangedCloudSession>[0]['guards'] = {},
  attempt = beginCloudConnectAttempt()
) {
  return commitExchangedCloudSession({
    config,
    profileId,
    userDataPath,
    attempt,
    exchange,
    guards
  })
}

function storedRefreshToken(): string | null {
  const stored = readCloudSession(profileId, userDataPath)
  return stored.status === 'found' ? stored.session.refreshToken : null
}

async function revokedTokens(): Promise<string[]> {
  await new Promise((resolve) => setImmediate(resolve))
  return client.revokeOrcaCloudSession.mock.calls.map(([, session]) => session.refreshToken)
}

function signInAs(exchange: OrcaCloudSessionExchangeResponse): void {
  signInCloudSession(profileId, userDataPath, exchange)
  linkOrcaProfileToCloud(profileId, exchange.cloud, userDataPath)
}

function linkedUserId(): string | undefined {
  return ensureActiveOrcaProfile(userDataPath).profile.cloud?.userId
}

describe('commitExchangedCloudSession', () => {
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-session-commit-'))
    installSealing({ kind: 'os-keychain' })
    client.revokeOrcaCloudSession.mockReset()
    left.mockReset()
    client.revokeOrcaCloudSession.mockResolvedValue(undefined)
    cleanup.failBeforeIndex = false
    cleanup.failAfterIndex = false
    profileId = ensureActiveOrcaProfile(userDataPath).profile.id
    signInAs(exchangeFor('user-a', 'a-token'))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  it.each([true, false])(
    'retains a failed lock write on revocation (disk restored: %s)',
    (restored) => {
      const apply = (agentCliUpdateMode: 'member' | 'off') =>
        commitCloudSessionCapabilities(
          profileId,
          userDataPath,
          takeCloudSessionTicket(profileId, userDataPath),
          {
            capabilities: {
              flags: { team_settings: true },
              refreshedAt: 1,
              receivedAt: 10000,
              refreshedAtSource: 'server',
              teamPolicy: { orgIds: ['o'], agentCliUpdateMode }
            }
          }
        )
      apply('member')
      const tmp = `${getOrcaProfileIndexPath(userDataPath)}.tmp`
      mkdirSync(tmp)
      expect(() => apply('off')).toThrow()
      if (restored) {
        rmSync(tmp, { recursive: true })
      }
      signOutRevokedCloudSession(
        profileId,
        userDataPath,
        sessionFromExchange(exchangeFor('user-a', 'a-token'))
      )
      expect(storedRefreshToken()).toBeNull()
      expect(ensureActiveOrcaProfile(userDataPath).profile.cloud?.lastAgentCliLock?.mode).toBe(
        'off'
      )
    }
  )

  it.each(['not_governed', 'member', 'auto', 'off'] as const)(
    'remembers %s across revoked session cleanup and index reload',
    (mode) => {
      const capabilities = {
        flags: { team_settings: mode !== 'not_governed' },
        refreshedAt: 1,
        receivedAt: 10000,
        refreshedAtSource: 'server' as const,
        teamPolicy:
          mode === 'not_governed' ? undefined : { orgIds: ['o'], agentCliUpdateMode: mode }
      }
      commitCloudSessionCapabilities(
        profileId,
        userDataPath,
        takeCloudSessionTicket(profileId, userDataPath),
        { capabilities }
      )
      signOutRevokedCloudSession(
        profileId,
        userDataPath,
        sessionFromExchange(exchangeFor('user-a', 'a-token'))
      )
      const cloud = ensureActiveOrcaProfile(userDataPath).profile.cloud
      expect(cloud?.lastAgentCliLock?.mode).toBe(mode)
      expect(agentCliPolicy({ state: 'reconnect-required', cloud })).toBe(
        mode === 'member' || mode === 'not_governed' ? 'member' : 'pending'
      )
    }
  )

  it.each([
    {},
    { capabilities: { flags: { team_settings: 'invalid' }, refreshedAt: 2 } },
    { capabilities: { flags: { team_settings: true }, refreshedAt: 2, teamPolicy: { orgIds: [] } } }
  ])('retains Off across an unavailable policy reply, rotation and expiry (%j)', async (body) => {
    const ticket = () => takeCloudSessionTicket(profileId, userDataPath)
    const exchange = exchangeFor('user-a', 'a-token')
    const session = sessionFromExchange(exchange)
    commitCloudSessionCapabilities(profileId, userDataPath, ticket(), {
      capabilities: {
        flags: { team_settings: true },
        refreshedAt: 1,
        receivedAt: 10000,
        refreshedAtSource: 'server',
        teamPolicy: { orgIds: ['o'], agentCliUpdateMode: 'off' }
      }
    })
    vi.stubGlobal('fetch', async () => Response.json(body))
    const reply = await refreshOrcaCloudCapabilities(
      { ...config, capabilitiesEndpoint: 'https://auth.example.test/capabilities' },
      session
    )
    expect(reply.capabilities.refreshedAtSource).toBe('fallback')
    commitCloudSessionCapabilities(profileId, userDataPath, ticket(), reply)
    const committed = commitCloudSessionRotation(profileId, userDataPath, ticket(), session, {
      ...exchange,
      refreshToken: 'replacement',
      capabilities: reply.capabilities
    })
    const next = committed?.session
    expect(next?.refreshToken).toBe('replacement')
    const cloud = ensureActiveOrcaProfile(userDataPath).profile.cloud
    expect(cloud?.lastAgentCliLock?.mode).toBe('off')
    expect(agentCliPolicy({ state: 'connected', cloud, capabilities: next?.capabilities })).toBe(
      'pending'
    )
    if (!next) {
      throw new Error('Rotation failed')
    }
    signOutRevokedCloudSession(profileId, userDataPath, next)
    expect(
      agentCliPolicy({
        state: 'reconnect-required',
        cloud: ensureActiveOrcaProfile(userDataPath).profile.cloud
      })
    ).toBe('pending')
  })

  it('takes this computer off the phones’ list before a sign-in ends, and only when its account goes', async () => {
    signInAs(exchangeFor('ada', 'first'))
    await commit(exchangeFor('ada', 'again'))
    expect(await revokedTokens()).toEqual(['first'])
    expect(left).not.toHaveBeenCalled()

    const order: string[] = []
    left.mockImplementation(async (_path, _config, account, { refreshToken }) => {
      await new Promise((resolve) => setImmediate(resolve))
      order.push(`leave ${account?.userId} ${refreshToken}`)
    })
    client.revokeOrcaCloudSession.mockImplementation(async (_config, { refreshToken }) => {
      order.push(`end ${refreshToken}`)
    })
    await commit(exchangeFor('bob', 'other'))
    await vi.waitFor(() => expect(order).toEqual(['leave ada again', 'end again']))
    vi.stubEnv('ORCA_CLOUD_API_URL', 'https://auth.example.test')
    vi.stubEnv('ORCA_CLOUD_CLIENT_ID', 'client-sample')
    await signOutCurrentOrcaProfile(userDataPath)
    expect(order.slice(2)).toEqual(['leave bob other', 'end other'])
  })

  it('keeps newer policy and spent-token replacements when older replies finish last', () => {
    const ticket = () => takeCloudSessionTicket(profileId, userDataPath)
    const rotation = ticket()
    const slow = ticket()
    const exchange = exchangeFor('user-a', 'a-token')
    const caps = (agentCliUpdateMode: 'off' | 'auto') => ({
      flags: { team_settings: true },
      refreshedAt: 1,
      receivedAt: 10000,
      refreshedAtSource: 'server' as const,
      teamPolicy: { orgIds: ['o'], agentCliUpdateMode }
    })
    const off = caps('off')
    commitCloudSessionCapabilities(profileId, userDataPath, ticket(), { capabilities: off })
    expect(
      commitCloudSessionCapabilities(profileId, userDataPath, slow, { capabilities: caps('auto') })
    ).toBeNull()
    const committed = commitCloudSessionRotation(
      profileId,
      userDataPath,
      rotation,
      sessionFromExchange(exchange),
      { ...exchange, refreshToken: 'new', capabilities: caps('auto') }
    )
    expect(committed?.session).toMatchObject({ refreshToken: 'new', capabilities: off })
    expect(ensureActiveOrcaProfile(userDataPath).profile.cloud?.lastAgentCliLock?.mode).toBe('off')
  })

  it('decodes legacy and malformed receipts without trusting the numeric timestamp', () => {
    for (const metadata of [
      {},
      { receivedAt: -1, refreshedAtSource: 'server' },
      { receivedAt: 2, refreshedAtSource: 'invalid' },
      { receivedAt: 2, refreshedAtSource: 'server' }
    ]) {
      const session = sessionFromExchange(exchangeFor('user-a', 'a-token'))
      Object.assign(session.capabilities, metadata)
      const ciphertext = Buffer.from(`sealed:${JSON.stringify(session)}`).toString('base64')
      const decoded = decodeStoredOrcaCloudSession(
        JSON.stringify({ version: 1, format: 'electron-safe-storage-v1', ciphertext })
      )
      expect(decoded).toMatchObject({
        status: 'found',
        session: {
          refreshToken: 'a-token',
          capabilities: {
            refreshedAtSource:
              metadata.receivedAt === 2 && metadata.refreshedAtSource === 'server'
                ? 'server'
                : 'fallback'
          }
        }
      })
      if (decoded.status === 'found') {
        expect(decoded.session.capabilities.receivedAt).toBe(
          metadata.receivedAt === 2 ? 2 : undefined
        )
      }
    }
  })

  it('switches accounts, stamps the new identity and revokes the replaced session', async () => {
    await expect(commit(exchangeFor('user-b', 'b-token'))).resolves.toMatchObject({
      status: 'committed'
    })

    const stored = readCloudSession(profileId, userDataPath)
    expect(linkedUserId()).toBe('user-b')
    expect(stored.status === 'found' && stored.session.identity).toEqual({
      userId: 'user-b',
      cloudProfileId: 'cp-user-b'
    })
    expect(await revokedTokens()).toEqual(['a-token'])
  })

  it('keeps the old account and revokes the new session when linking fails before the index changes', async () => {
    cleanup.failBeforeIndex = true

    await expect(commit(exchangeFor('user-b', 'b-token'))).resolves.toEqual({
      status: 'refused',
      error: 'EIO: i/o error'
    })

    expect(linkedUserId()).toBe('user-a')
    expect(storedRefreshToken()).toBe('a-token')
    expect(await revokedTokens()).toEqual(['b-token'])
  })

  it('finishes the change when linking fails after the index names the new account', async () => {
    cleanup.failAfterIndex = true
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    await expect(commit(exchangeFor('user-b', 'b-token'))).resolves.toMatchObject({
      status: 'committed'
    })

    expect(linkedUserId()).toBe('user-b')
    expect(storedRefreshToken()).toBe('b-token')
    expect(await revokedTokens()).toEqual(['a-token'])
    const active = ensureActiveOrcaProfile(userDataPath)
    await expect(readFreshOrcaCloudSession(config, active, userDataPath)).resolves.toMatchObject({
      status: 'found',
      session: { refreshToken: 'b-token' }
    })
  })

  it('restores a pre-upgrade session under its own account, never as the new one', async () => {
    // Saved before sessions carried an identity.
    const legacy = exchangeFor('user-a', 'legacy-a')
    saveOrcaCloudSession(profileId, userDataPath, {
      accessToken: legacy.accessToken,
      refreshToken: legacy.refreshToken,
      expiresAt: legacy.expiresAt,
      organizations: [],
      capabilities: legacy.capabilities
    })
    cleanup.failBeforeIndex = true

    await expect(commit(exchangeFor('user-b', 'b-token'))).resolves.toMatchObject({
      status: 'refused'
    })

    const restored = readCloudSession(profileId, userDataPath)
    expect(restored.status === 'found' && restored.session).toMatchObject({
      refreshToken: 'legacy-a',
      identity: { userId: 'user-a', cloudProfileId: 'cp-user-a' }
    })
  })

  it('revokes the new session when the ownership guard itself throws', async () => {
    const mayCommit = vi.fn((): string | null => {
      throw Object.assign(new Error('EIO: profile index unreadable'), { code: 'EIO' })
    })

    await expect(commit(exchangeFor('user-b', 'b-token'), { mayCommit })).resolves.toEqual({
      status: 'refused',
      error: 'EIO: profile index unreadable'
    })
    expect(storedRefreshToken()).toBe('a-token')
    expect(await revokedTokens()).toEqual(['b-token'])
  })

  it('never uses a session stamped for a user other than the one the profile is linked to', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fresh-session read uses only profile.id and profile.cloud.
    const active = {
      profile: {
        id: profileId,
        cloud: { userId: 'user-b', cloudProfileId: 'cp-user-b', email: 'b@x', linkedAt: 1 }
      }
    } as unknown as ActiveOrcaProfileState

    await expect(readFreshOrcaCloudSession(config, active, userDataPath)).resolves.toEqual({
      status: 'reconnect-required'
    })
  })

  it('refuses unsealed storage for a strict commit and keeps the old account', async () => {
    installSealing({ kind: 'none', reason: 'the keyring uses basic_text.' }, true)

    await expect(
      commit(exchangeFor('user-b', 'b-token'), { requireSealedStorage: true })
    ).resolves.toEqual({
      status: 'refused',
      error: "Orca can't save your sign-in on this host: the keyring uses basic_text."
    })
    expect(await revokedTokens()).toEqual(['b-token'])
    expect(linkedUserId()).toBe('user-a')
  })

  it('refuses a strict commit that would only be kept in memory', async () => {
    installSealing({ kind: 'os-keychain' }, false)

    await expect(
      commit(exchangeFor('user-b', 'b-token'), { requireSealedStorage: true })
    ).resolves.toMatchObject({ status: 'refused' })
    expect(await revokedTokens()).toEqual(['b-token'])
  })

  it('still lets the desktop keep a memory-only session when no seal is required', async () => {
    installSealing({ kind: 'os-keychain' }, false)

    await expect(commit(exchangeFor('user-a', 'a2-token'))).resolves.toMatchObject({
      status: 'committed'
    })
    expect(readCloudSession(profileId, userDataPath)).toMatchObject({
      status: 'found',
      persistence: 'memory-only'
    })
  })

  it('reports a refresh rotated under required-but-untrusted sealing as memory-only, then seals the held successor once trusted again', async () => {
    signInAs({ ...exchangeFor('user-a', 'a-expired'), expiresAt: 1 })
    // The backend can still seal, but basic_text no longer qualifies under the requirement.
    installSealing({ kind: 'none', reason: 'the keyring uses basic_text.' })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.stubGlobal('fetch', async () =>
      Response.json({
        accessToken: 'access-a-rotated',
        refreshToken: 'a-rotated',
        expiresAt: 4_000_000_000_000,
        cloud: { cloudProfileId: 'cp-user-a', userId: 'user-a', email: 'user-a@example.test' },
        capabilities: { flags: {}, refreshedAt: 1 }
      })
    )
    let invalidations = 0
    const unsubscribe = onOrcaCloudSessionInvalidated(() => {
      invalidations += 1
    })
    try {
      setRequireOsBackedCredentialProtectionResolver(() => true)
      const result = await readFreshOrcaCloudSession(
        { ...config, refreshEndpoint: 'https://auth.example.test/refresh' },
        ensureActiveOrcaProfile(userDataPath),
        userDataPath
      )
      // Success is reported with its durability: the successor is held in memory only, the
      // spent file is gone (no replay), and listeners were told so auth status can say so.
      expect(result).toMatchObject({
        status: 'found',
        persistence: 'memory-only',
        session: { refreshToken: 'a-rotated' }
      })
      expect(invalidations).toBe(1)
      expect(readCloudSession(profileId, userDataPath)).toMatchObject({
        status: 'found',
        persistence: 'memory-only',
        session: { refreshToken: 'a-rotated' }
      })
      expect(getCurrentOrcaProfileAuthStatus(userDataPath)).toMatchObject({
        persistence: 'memory-only'
      })
      // Failed recovery retries above must not have cleared the warning.
      expect(invalidations).toBe(1)

      // While this process still holds the successor, restored trusted sealing persists it.
      installSealing({ kind: 'os-keychain' })
      expect(readCloudSession(profileId, userDataPath)).toMatchObject({
        status: 'found',
        persistence: 'encrypted',
        session: { refreshToken: 'a-rotated' }
      })
      // Recovery saved the successor, so listeners refresh and the warning clears.
      expect(invalidations).toBe(2)
    } finally {
      unsubscribe()
      _resetRequireOsBackedCredentialProtectionForTests()
    }
  })

  it('retains the pending rotation when a retry only reaches memory-only, then persists it once sealing returns', async () => {
    signInAs({ ...exchangeFor('user-a', 'a-expired'), expiresAt: 1 })
    installSealing({ kind: 'none', reason: 'the keyring uses basic_text.' })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.stubGlobal('fetch', async () =>
      Response.json({
        accessToken: 'access-a-rotated',
        refreshToken: 'a-rotated',
        expiresAt: 4_000_000_000_000,
        cloud: { cloudProfileId: 'cp-user-a', userId: 'user-a', email: 'user-a@example.test' },
        capabilities: { flags: {}, refreshedAt: 1 }
      })
    )
    try {
      setRequireOsBackedCredentialProtectionResolver(() => true)
      await readFreshOrcaCloudSession(
        { ...config, refreshEndpoint: 'https://auth.example.test/refresh' },
        ensureActiveOrcaProfile(userDataPath),
        userDataPath
      )
      expect(readCloudSession(profileId, userDataPath)).toMatchObject({
        status: 'found',
        persistence: 'memory-only',
        session: { refreshToken: 'a-rotated' }
      })

      // Requirement off while sealing is still unavailable: the retry can only reach
      // memory-only, so the pending entry must survive for a later retry.
      setRequireOsBackedCredentialProtectionResolver(() => false)
      expect(readCloudSession(profileId, userDataPath)).toMatchObject({
        status: 'found',
        persistence: 'memory-only',
        session: { refreshToken: 'a-rotated' }
      })

      // Once sealing returns, a later read persists the held successor.
      installSealing({ kind: 'os-keychain' })
      expect(readCloudSession(profileId, userDataPath)).toMatchObject({
        status: 'found',
        persistence: 'encrypted',
        session: { refreshToken: 'a-rotated' }
      })
    } finally {
      _resetRequireOsBackedCredentialProtectionForTests()
    }
  })

  it('keeps a Team Browser Use denial across restart after a refused rotation discards the session file', async () => {
    signInAs({ ...exchangeFor('user-a', 'a-expired'), expiresAt: 1 })
    installSealing({ kind: 'none', reason: 'the keyring uses basic_text.' })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.stubGlobal('fetch', async () =>
      Response.json({
        accessToken: 'access-a-rotated',
        refreshToken: 'a-rotated',
        expiresAt: 4_000_000_000_000,
        cloud: { cloudProfileId: 'cp-user-a', userId: 'user-a', email: 'user-a@example.test' },
        capabilities: {
          flags: { team_settings: true, 'desktop.browserUse': false },
          teamPolicy: { orgIds: ['org-a'] },
          refreshedAt: 1
        }
      })
    )
    const finish = (session: Awaited<ReturnType<typeof readStoredTeamPolicySession>>) =>
      initializeActiveTeamProfile(
        userDataPath,
        ensureActiveOrcaProfile(userDataPath).profile
      )(session)
    try {
      setRequireOsBackedCredentialProtectionResolver(() => true)
      await readFreshOrcaCloudSession(
        { ...config, refreshEndpoint: 'https://auth.example.test/refresh' },
        ensureActiveOrcaProfile(userDataPath),
        userDataPath
      )
      // The spent session file is gone, as on restart after a refused rotation.
      expect(existsSync(getOrcaCloudSessionPath(profileId, userDataPath))).toBe(false)

      const snapshot = await readStoredTeamPolicySession(profileId, userDataPath)
      expect(snapshot).toMatchObject({
        identity: { userId: 'user-a', cloudProfileId: 'cp-user-a' },
        capabilities: { flags: { 'desktop.browserUse': false } }
      })
      expect(snapshot?.accessToken).toBe('')
      expect(snapshot?.policyOnly).toBe(true)
      finish(snapshot)
      expect(isTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.browserUse)).toBe(true)
    } finally {
      observeActiveTeamSession(userDataPath, profileId, undefined)
      _resetRequireOsBackedCredentialProtectionForTests()
    }
  })

  it('drops an exchange the person cancelled, keeping the old account and revoking the new one', async () => {
    const cancelled = new AbortController()
    cancelled.abort()

    await expect(
      commit(exchangeFor('user-b', 'b-token'), { signal: cancelled.signal })
    ).resolves.toEqual({ status: 'cancelled' })
    expect(storedRefreshToken()).toBe('a-token')
    expect(await revokedTokens()).toEqual(['b-token'])
  })

  it('drops an exchange a sign-out superseded, and survives a failing revoke', async () => {
    const attempt = beginCloudConnectAttempt()
    supersedeCloudConnectAttempts()
    client.revokeOrcaCloudSession.mockRejectedValue(new Error('offline'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    await expect(commit(exchangeFor('user-b', 'b-token'), {}, attempt)).resolves.toEqual({
      status: 'cancelled'
    })
    expect(await revokedTokens()).toEqual(['b-token'])
    expect(warn).toHaveBeenCalledWith('[orca-account] Could not revoke an unused sign-in')
  })

  it('lets the ownership guard refuse a different account before anything is saved', async () => {
    const mayCommit = vi.fn(({ nextUserId }: { nextUserId: string }) =>
      nextUserId === 'user-a' ? null : 'Links belong to A.'
    )

    await expect(commit(exchangeFor('user-b', 'b-token'), { mayCommit })).resolves.toEqual({
      status: 'refused',
      error: 'Links belong to A.'
    })
    expect(storedRefreshToken()).toBe('a-token')
    expect(mayCommit).toHaveBeenCalledWith({
      profileId,
      nextUserId: 'user-b',
      currentUserId: 'user-a'
    })
    await expect(commit(exchangeFor('user-a', 'a2-token'), { mayCommit })).resolves.toMatchObject({
      status: 'committed'
    })
  })

  it('persists one unexpectedSignoutEventId per revocation, clears it on sign-in, and skips it on explicit sign-out', async () => {
    vi.stubEnv('ORCA_CLOUD_API_URL', 'https://auth.example.test')
    vi.stubEnv('ORCA_CLOUD_CLIENT_ID', 'client-sample')

    const expiredExchange = { ...exchangeFor('user-a', 'a-expired'), expiresAt: 1 }
    signInAs(expiredExchange)
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(JSON.stringify({ error: 'invalid_refresh_token', reason: 'revoked' }), {
          status: 401,
          headers: { 'content-type': 'application/json' }
        })
    )
    const observedEvents: (string | undefined)[] = []
    const unsubscribe = onOrcaCloudSessionInvalidated(() => {
      observedEvents.push(
        getCurrentOrcaProfileAuthStatus(userDataPath).cloud?.unexpectedSignoutEventId
      )
    })
    try {
      const refreshResult = await readFreshOrcaCloudSession(
        { ...config, refreshEndpoint: 'https://auth.example.test/refresh' },
        ensureActiveOrcaProfile(userDataPath),
        userDataPath
      )
      expect(refreshResult).toEqual({ status: 'reconnect-required' })
    } finally {
      unsubscribe()
    }

    const firstStatus = getCurrentOrcaProfileAuthStatus(userDataPath)
    const firstEventId = firstStatus.cloud?.unexpectedSignoutEventId
    expect(firstStatus.state).toBe('reconnect-required')
    expect(firstEventId).toMatch(/\S+/)
    expect(observedEvents).toEqual([firstEventId])

    // A concurrent waiter seeing the same rejected token must not mint a second event id.
    expect(
      signOutRevokedCloudSession(profileId, userDataPath, sessionFromExchange(expiredExchange))
    ).toBe(false)
    expect(
      readProfileIndex(getOrcaProfileIndexPath(userDataPath))?.profiles.find(
        (p) => p.id === profileId
      )?.cloud?.unexpectedSignoutEventId
    ).toBe(firstEventId)

    // If session-file deletion failed and the same revoked token is rejected again after restart,
    // keep the existing event id instead of minting a new one for the same sign-out.
    signInCloudSession(profileId, userDataPath, expiredExchange)
    expect(
      signOutRevokedCloudSession(profileId, userDataPath, sessionFromExchange(expiredExchange))
    ).toBe(true)
    expect(getCurrentOrcaProfileAuthStatus(userDataPath).cloud?.unexpectedSignoutEventId).toBe(
      firstEventId
    )

    // Signing back in clears the marker; a later revocation mints a distinct event id.
    await expect(commit(exchangeFor('user-a', 'a-token-2'))).resolves.toMatchObject({
      status: 'committed'
    })
    const reconnectedStatus = getCurrentOrcaProfileAuthStatus(userDataPath)
    expect(reconnectedStatus.state).toBe('connected')
    expect(reconnectedStatus.cloud?.unexpectedSignoutEventId).toBeUndefined()

    expect(
      signOutRevokedCloudSession(
        profileId,
        userDataPath,
        sessionFromExchange(exchangeFor('user-a', 'a-token-2'))
      )
    ).toBe(true)
    const secondStatus = getCurrentOrcaProfileAuthStatus(userDataPath)
    const secondEventId = secondStatus.cloud?.unexpectedSignoutEventId
    expect(secondStatus.state).toBe('reconnect-required')
    expect(secondEventId).toMatch(/\S+/)
    expect(secondEventId).not.toBe(firstEventId)

    // Explicit sign-out unlinks the profile and never records an unexpected sign-out event.
    await expect(commit(exchangeFor('user-a', 'a-token-3'))).resolves.toMatchObject({
      status: 'committed'
    })
    const signedOut = await signOutCurrentOrcaProfile(userDataPath)
    expect(signedOut.status).toBe('signed-out')
    expect(signedOut.auth.state).toBe('local')
    expect(signedOut.auth.cloud).toBeUndefined()
  })
})
