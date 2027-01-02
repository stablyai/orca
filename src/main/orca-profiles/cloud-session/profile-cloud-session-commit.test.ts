import { readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getSecretStore,
  setSecretStore,
  type SecretSealing
} from '#shared/secure-storage/secret-store'
import type { OrcaCloudAuthConfig } from '../cloud-auth/profile-cloud-auth-config'
import type { OrcaCloudSessionExchangeResponse } from './profile-cloud-session-exchange'
import type { ActiveOrcaProfileState } from '../profile-index-store'
import { refreshOrcaCloudCapabilities } from '../cloud-auth/profile-cloud-client'
import type * as ProfileCloudClient from '../cloud-auth/profile-cloud-client'
import type * as ArtifactCloudCleanup from '../cloud-auth/profile-artifact-cloud-cleanup'
import { botAccountSwitchBlocker } from '../../bots/chats/bot-account-switch-blocker'
import { BotSchema } from '#shared/bot-types'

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
  isCloudConnectAttemptSuperseded,
  supersedeCloudConnectAttempts
} from '../cloud-auth/profile-cloud-connect-attempts'
import { OrcaAccountService } from '../orca-account-service'
import { linkOrcaProfileToCloud } from '../cloud-auth/profile-cloud-index'
import { agentCliPolicy } from '#shared/updater/agent-cli-update-mode'
import {
  readCloudSession,
  signInCloudSession,
  takeCloudSessionTicket,
  commitCloudSessionCapabilities,
  commitCloudSessionRotation,
  signOutRevokedCloudSession,
  sessionFromExchange
} from './profile-cloud-session-owner'
import { readFreshOrcaCloudSession, settleCloudSessions } from './profile-cloud-session-refresh'
import { onOrcaCloudSessionInvalidated } from './profile-cloud-session-invalidation'
import {
  clearMemoryCloudSession,
  clearOrcaCloudSession,
  getOrcaCloudSessionPath,
  loadDesktopSession,
  saveOrcaCloudSession
} from './profile-cloud-session-store'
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

  it('revokes both sessions when signing out during a replacement save', async () => {
    vi.stubEnv('ORCA_CLOUD_API_URL', 'https://auth.example.test')
    vi.stubEnv('ORCA_CLOUD_CLIENT_ID', 'client-sample')
    const seal = Promise.withResolvers<Buffer>()
    const sealing = Promise.withResolvers<void>()
    setSecretStore({
      ...getSecretStore(),
      encryptStringAsync: () => {
        sealing.resolve()
        return seal.promise
      }
    })
    const saving = commit(exchangeFor('user-b', 'b-token'))
    await sealing.promise
    const leaving = signOutCurrentOrcaProfile(userDataPath)
    seal.resolve(Buffer.from('sealed'))
    expect((await saving).status).toBe('cancelled')
    expect((await leaving).auth.state).toBe('local')
    expect(storedRefreshToken()).toBeNull()
    expect((await revokedTokens()).sort()).toEqual(['a-token', 'b-token'])
  })

  it('allows only the linked account to reconnect while a legacy sealed session remains', async () => {
    vi.stubEnv('ORCA_CLOUD_API_URL', 'https://auth.example.test')
    vi.stubEnv('ORCA_CLOUD_CLIENT_ID', 'client-sample')
    const legacy = sessionFromExchange(exchangeFor('user-a', 'legacy-a'))
    delete legacy.identity
    saveOrcaCloudSession(profileId, userDataPath, legacy)
    const path = getOrcaCloudSessionPath(profileId, userDataPath)
    const saved = readFileSync(path)
    clearMemoryCloudSession(profileId, userDataPath)
    const secrets = getSecretStore()
    setSecretStore({
      ...secrets,
      isEncryptionAvailable: () => false,
      encryptStringAsync: async (value) => secrets.encryptString(value),
      decryptStringAsync: async (value) => secrets.decryptString(value)
    })
    await loadDesktopSession(profileId, userDataPath)
    expect(getCurrentOrcaProfileAuthStatus(userDataPath)).toMatchObject({
      state: 'reconnect-required',
      cloud: { userId: 'user-a' }
    })
    expect((await commit(exchangeFor('user-b', 'other'))).status).toBe('refused')
    expect(readFileSync(path).equals(saved)).toBe(true)
    const relink = exchangeFor('user-a', 'failed')
    relink.cloud.cloudProfileId = 'another-profile'
    cleanup.failBeforeIndex = true
    expect(await commit(relink)).toMatchObject({
      status: 'refused',
      error: 'EIO: i/o error'
    })
    expect(readFileSync(path).equals(saved)).toBe(true)
    expect(storedRefreshToken()).toBeNull()
    cleanup.failBeforeIndex = false
    expect((await commit(exchangeFor('user-a', 'new-token'))).status).toBe('committed')
    expect(readCloudSession(profileId, userDataPath)).toMatchObject({
      persistence: 'memory-only',
      session: { refreshToken: 'new-token' }
    })
    expect((await commit(exchangeFor('user-b', 'second'))).status).toBe('refused')
    expect(storedRefreshToken()).toBe('new-token')
    expect(readFileSync(path).equals(saved)).toBe(true)
    await signOutCurrentOrcaProfile(userDataPath)
    expect((await commit(exchangeFor('user-b', 'after-signout'))).status).toBe('committed')
    expect((await commit(exchangeFor('user-c', 'no-file'))).status).toBe('committed')
  })

  it('retries a failed session load before revoking the saved account on sign-out', async () => {
    vi.stubEnv('ORCA_CLOUD_API_URL', 'https://example.invalid')
    vi.stubEnv('ORCA_CLOUD_CLIENT_ID', 'client-sample')
    const path = getOrcaCloudSessionPath(profileId, userDataPath)
    const saved = readFileSync(path)
    clearOrcaCloudSession(profileId, userDataPath)
    writeFileSync(path, saved)
    const secrets = getSecretStore()
    setSecretStore({
      ...secrets,
      encryptStringAsync: async (value) => secrets.encryptString(value),
      decryptStringAsync: vi
        .fn(async (value: Buffer) => secrets.decryptString(value))
        .mockRejectedValueOnce(new Error('disconnected'))
    })
    expect((await loadDesktopSession(profileId, userDataPath))?.status).toBe('unreadable')
    expect((await signOutCurrentOrcaProfile(userDataPath)).auth.state).toBe('local')
    expect(await revokedTokens()).toEqual(['a-token'])
  })

  it('does not restore a temporary session when sign-out never reached the desktop', async () => {
    clearOrcaCloudSession(profileId, userDataPath)
    let retained: string | null = null
    setSecretStore({
      ...getSecretStore(),
      isEncryptionAvailable: () => false,
      encryptStringAsync: async () => {
        throw new Error('no keyring')
      },
      sessionMemory: {
        read: async () => retained,
        write: async (_, value) => {
          retained = value
        },
        delete: () => {}
      }
    })
    expect((await commit(exchangeFor('user-b', 'b-token'))).status).toBe('committed')
    expect(retained).toContain('b-token')
    await signOutCurrentOrcaProfile(userDataPath)
    expect(retained).toContain('b-token')
    expect((await loadDesktopSession(profileId, userDataPath))?.status).toBe('missing')
  })

  it('retains the rotation across a lost sealing reply without writing plaintext', async () => {
    const path = getOrcaCloudSessionPath(profileId, userDataPath)
    const original = readFileSync(path, 'utf8')
    setSecretStore({
      ...getSecretStore(),
      isEncryptionAvailable: (format) => format === 'electron-sync',
      encryptStringAsync: async () => {
        throw new Error('disconnected')
      }
    })
    const rotated = sessionFromExchange(exchangeFor('user-a', 'rotated'))
    saveOrcaCloudSession(profileId, userDataPath, rotated, { spentOnFailure: true })
    const active = ensureActiveOrcaProfile(userDataPath)
    expect(await readFreshOrcaCloudSession(config, active, userDataPath)).toMatchObject({
      status: 'found',
      session: { refreshToken: 'rotated' }
    })
    expect(readFileSync(path, 'utf8')).toBe(original)
    await expect(settleCloudSessions()).rejects.toThrow('orca_cloud_session_save_failed')
    setSecretStore({ ...getSecretStore(), encryptStringAsync: async () => Buffer.from('sealed') })
    await settleCloudSessions()
    expect(storedRefreshToken()).toBe('rotated')
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({
      format: 'electron-safe-storage-v1',
      ciphertext: 'c2VhbGVk'
    })
  })

  it('restores the previous sign-in when a bot link blocks replacement during sealing', async () => {
    const path = getOrcaCloudSessionPath(profileId, userDataPath)
    let blocked = false
    setSecretStore({
      ...getSecretStore(),
      encryptStringAsync: async (text) => {
        blocked = true
        return Buffer.from(text)
      }
    })
    const result = await commit(exchangeFor('user-b', 'b-token'), {
      mayCommit: () => (blocked ? 'linked' : null)
    })
    expect(result).toEqual({ status: 'refused', error: 'linked' })
    expect(linkedUserId()).toBe('user-a')
    expect(storedRefreshToken()).toBe('a-token')
    const { ciphertext } = JSON.parse(readFileSync(path, 'utf8'))
    expect(JSON.parse(Buffer.from(ciphertext, 'base64').toString()).refreshToken).toBe('a-token')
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
    const next = commitCloudSessionRotation(profileId, userDataPath, ticket(), session, {
      ...exchange,
      refreshToken: 'replacement',
      capabilities: reply.capabilities
    })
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

  it.each([
    [{}, true],
    [{ capabilities: null }, true],
    [{ capabilities: { flags: null, refreshedAt: 2 } }, true],
    [{ capabilities: { flags: {}, refreshedAt: 2 } }, undefined]
  ])('takes saved sharing away only with an answer that lists rights (%j)', async (body, kept) => {
    const session = sessionFromExchange({
      ...exchangeFor('user-a', 'a-token'),
      capabilities: {
        flags: { 'bots.teamSharing': true, 'relay.oneLink': true },
        refreshedAt: 1,
        refreshedAtSource: 'server'
      }
    })
    vi.stubGlobal('fetch', async () => Response.json(body))
    const reply = await refreshOrcaCloudCapabilities(
      { ...config, capabilitiesEndpoint: 'https://auth.example.test/capabilities' },
      session
    )
    expect(reply.capabilities.flags['bots.teamSharing']).toBe(kept)
    expect(reply.capabilities.flags['relay.oneLink']).toBeUndefined()
  })

  it('signs out only the expected account, and leaves a replacement and its services running', async () => {
    vi.stubEnv('ORCA_CLOUD_API_URL', 'https://auth.example.test')
    vi.stubEnv('ORCA_CLOUD_CLIENT_ID', 'client-sample')
    const stopped = vi.fn()
    const account = new OrcaAccountService({
      openBrowser: async () => {},
      userDataPath: () => userDataPath,
      hooks: { onBeforeSignOut: stopped }
    })
    await commit(exchangeFor('user-b', 'b-token'))
    client.revokeOrcaCloudSession.mockClear()
    const pendingSignIn = beginCloudConnectAttempt()

    await expect(account.signOut({ expectedUserId: 'user-a' })).resolves.toMatchObject({
      status: 'account-changed',
      auth: { state: 'connected', cloud: { userId: 'user-b' } }
    })
    expect(storedRefreshToken()).toBe('b-token')
    expect(await revokedTokens()).toEqual([])
    expect(stopped).not.toHaveBeenCalled()
    expect(isCloudConnectAttemptSuperseded(pendingSignIn)).toBe(false)

    await expect(account.signOut({ expectedUserId: 'user-b' })).resolves.toMatchObject({
      status: 'signed-out',
      auth: { state: 'local' }
    })
    expect(linkedUserId()).toBeUndefined()
    expect(storedRefreshToken()).toBeNull()
    expect(await revokedTokens()).toEqual(['b-token'])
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
    const next = commitCloudSessionRotation(
      profileId,
      userDataPath,
      rotation,
      sessionFromExchange(exchange),
      { ...exchange, refreshToken: 'new', capabilities: caps('auto') }
    )
    expect(next).toMatchObject({ refreshToken: 'new', capabilities: off })
    expect(ensureActiveOrcaProfile(userDataPath).profile.cloud?.lastAgentCliLock?.mode).toBe('off')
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

  describe('with an assistant connected to other apps', () => {
    const owned = { ownerUserId: 'user-a' }
    const telegram = { telegramBotId: '1000000001', botUsername: 'sample_helper_bot' }
    const lark = { appId: 'cli_sample_app', region: 'feishu' }
    const slack = { appId: 'A0SAMPLE', teamId: 'T0SAMPLE' }
    const discord = { guildId: '100000000000000001', guildName: 'Sample server' }
    const linear = { workspaceId: 'sample-workspace', workspaceName: 'Sample workspace' }
    const teams = {
      companyId: '00000000-0000-4000-8000-000000000001',
      state: 'connected',
      since: 1
    }
    const refused = {
      status: 'refused',
      error: "Remove these bots' connectors or move the bots first: Sample helper."
    }

    function signInWith(links: object, userId: string) {
      const bot = BotSchema.parse({
        id: 'sample-helper',
        name: 'Sample helper',
        hostId: 'local',
        folder: 'sample-helper',
        folderWorkspaceId: 'folder:sample-helper',
        agent: 'claude',
        avatar: null,
        paused: false,
        notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true },
        members: [],
        slack: null,
        createdAt: 1,
        updatedAt: 1,
        ...links
      })
      const blocker = botAccountSwitchBlocker({
        bots: () => ({ list: () => [bot] }),
        profileId: () => profileId
      })
      return commit(exchangeFor(userId, `${userId}-new`), {
        mayCommit: ({ nextUserId, currentUserId }) => blocker.refusal(nextUserId, currentUserId)
      })
    }

    it.each([
      ['Telegram', { telegramBots: [telegram] }],
      ['Feishu/Lark', { larkApps: [lark] }]
    ])('lets a first sign-in through when %s was connected signed out', async (_app, links) => {
      await signOutCurrentOrcaProfile(userDataPath)

      await expect(signInWith(links, 'user-b')).resolves.toMatchObject({ status: 'committed' })
      expect(linkedUserId()).toBe('user-b')
    })

    it.each([
      ['Telegram', { telegramBots: [{ ...telegram, ...owned }] }],
      ['Feishu/Lark', { larkApps: [{ ...lark, ...owned }] }]
    ])('lets another account in when %s was connected under this one', async (_app, links) => {
      await expect(signInWith(links, 'user-b')).resolves.toMatchObject({ status: 'committed' })
      expect(linkedUserId()).toBe('user-b')
    })

    it.each([
      ['Slack', { slackApps: [slack] }, { slackApps: [{ ...slack, ...owned }] }],
      ['Discord', { discordServers: [discord] }, { discordServers: [{ ...discord, ...owned }] }],
      ['Linear', { linearWorkspaces: [linear] }, { linearWorkspaces: [{ ...linear, ...owned }] }],
      ['GitHub', { github: {} }, { github: owned }],
      ['Teams', { teamsCompanies: [teams] }, { teamsCompanies: [{ ...teams, ...owned }] }],
      [
        'Slack beside Telegram',
        { slackApps: [slack], telegramBots: [telegram] },
        { slackApps: [{ ...slack, ...owned }], telegramBots: [{ ...telegram, ...owned }] }
      ]
    ])('still refuses another account over %s', async (_app, unowned, ownedLinks) => {
      await expect(signInWith(unowned, 'user-b')).resolves.toEqual(refused)
      await expect(signInWith(ownedLinks, 'user-b')).resolves.toEqual(refused)
      expect(linkedUserId()).toBe('user-a')

      await signOutCurrentOrcaProfile(userDataPath)
      await expect(signInWith(unowned, 'user-a')).resolves.toEqual(refused)
      await expect(signInWith(ownedLinks, 'user-b')).resolves.toEqual(refused)
      await expect(signInWith(ownedLinks, 'user-a')).resolves.toMatchObject({ status: 'committed' })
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
