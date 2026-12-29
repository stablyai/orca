import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore, type SecretSealing } from '../../../shared/secure-storage/secret-store'
import type { OrcaCloudAuthConfig } from '../cloud-auth/profile-cloud-auth-config'
import type { OrcaCloudSessionExchangeResponse } from './profile-cloud-session-exchange'
import type { ActiveOrcaProfileState } from '../profile-index-store'
import {
  OrcaCloudRequestError,
  refreshOrcaCloudCapabilities
} from '../cloud-auth/profile-cloud-client'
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

import { openOrcaCloudConsole } from '../cloud-console/cloud-console-link'
import { selectCloudOrg } from '../cloud-org/profile-cloud-org-selection'
import { commitExchangedCloudSession } from './profile-cloud-session-commit'
import {
  beginCloudConnectAttempt,
  isCloudConnectAttemptSuperseded,
  supersedeCloudConnectAttempts
} from '../cloud-auth/profile-cloud-connect-attempts'
import { OrcaAccountService } from '../orca-account-service'
import { linkOrcaProfileToCloud } from '../cloud-auth/profile-cloud-index'
import { agentCliPolicy } from '../../../shared/updater/agent-cli-update-mode'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import {
  initializeActiveTeamProfile,
  isTeamFeatureBlocked
} from '../cloud-auth/active-team-capabilities'
import {
  readCloudSession,
  signInCloudSession,
  takeCloudSessionTicket,
  commitCloudSessionCapabilities,
  commitCloudSessionRotation,
  signOutCloudSession,
  signOutRevokedCloudSession,
  sessionFromExchange
} from './profile-cloud-session-owner'
import {
  readFreshOrcaCloudSession,
  refreshAfterRejectedAccessToken,
  runWithFreshOrcaCloudSession
} from './profile-cloud-session-refresh'
import { onOrcaCloudSessionInvalidated } from './profile-cloud-session-invalidation'
import { readStoredTeamPolicySession, saveOrcaCloudSession } from './profile-cloud-session-store'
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

function installSealing(
  sealing: SecretSealing,
  available = sealing.kind !== 'none',
  encryptString = (value: string) => Buffer.from(`sealed:${value}`)
): void {
  setSecretStore({
    isEncryptionAvailable: () => available,
    encryptString,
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
    // Keep the fixture on the stubbed fetch path even when a developer has a proxy.
    vi.stubEnv('no_proxy', 'auth.example.test')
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

  it('keeps a replacement sign-in when the previous refresh is rejected mid-rotation', async () => {
    const auth = { ...config, refreshEndpoint: 'https://auth.example.test/refresh' }
    const old = Promise.withResolvers<Response>()
    const current = Promise.withResolvers<Response>()
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
    )
    const refresh = (exchange: OrcaCloudSessionExchangeResponse) =>
      refreshAfterRejectedAccessToken(
        auth,
        ensureActiveOrcaProfile(userDataPath),
        userDataPath,
        sessionFromExchange(exchange)
      )
    const previous = refresh(exchangeFor('user-a', 'a-token'))
    const replacement = exchangeFor('user-a', 'replacement')
    await expect(commit(replacement)).resolves.toMatchObject({ status: 'committed' })
    const first = refresh(replacement)
    old.resolve(Response.json({ error: 'invalid_refresh_token' }, { status: 401 }))
    await previous
    expect(storedRefreshToken()).toBe('replacement')
    const joined = refresh(replacement)
    const lateRejection = refresh(exchangeFor('user-a', 'a-token'))
    current.resolve(Response.json(exchangeFor('user-a', 'rotated')))

    const results = await Promise.all([first, joined])
    await expect(lateRejection).resolves.toMatchObject({
      status: 'found',
      session: { accessToken: 'access-rotated' }
    })
    expect(storedRefreshToken()).toBe('rotated')
    expect(
      ensureActiveOrcaProfile(userDataPath).profile.cloud?.unexpectedSignoutEventId
    ).toBeUndefined()
    expect(results.map((result) => result.status)).toEqual(['found', 'found'])
  })

  describe('a team session whose rotation could not be saved', () => {
    const auth = { ...config, refreshEndpoint: 'https://auth.example.test/refresh' }
    const reply = () => Response.json(exchangeFor('user-a', 'rotated'))

    function holdRefresh(caller: 'fresh' | 'rejected-access', failingRetries: number) {
      const response = Promise.withResolvers<Response>()
      const request = vi.fn<typeof fetch>(() => response.promise)
      vi.stubGlobal('fetch', request)
      const unsaved = {
        ...sessionFromExchange(exchangeFor('user-a', 'unsaved')),
        expiresAt: 1,
        capabilities: {
          flags: { team_settings: true, 'relay.use': false },
          teamPolicy: { orgIds: ['org_a'] },
          refreshedAt: 1
        }
      }
      let failures = 1 + failingRetries
      installSealing({ kind: 'os-keychain' }, true, (value) => {
        if (failures > 0) {
          failures--
          throw new Error('sealing failed')
        }
        return Buffer.from(`sealed:${value}`)
      })
      const active = ensureActiveOrcaProfile(userDataPath)
      saveOrcaCloudSession(profileId, userDataPath, unsaved, { spentOnFailure: true })
      return {
        request,
        response,
        refresh: () =>
          caller === 'fresh'
            ? readFreshOrcaCloudSession(auth, active, userDataPath)
            : refreshAfterRejectedAccessToken(auth, active, userDataPath, unsaved),
        isBlockedAfterRestart: async () => {
          const finish = initializeActiveTeamProfile(userDataPath, active.profile)
          finish(await readStoredTeamPolicySession(profileId, userDataPath))
          return isTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.mobileRelay)
        }
      }
    }

    it.each(['fresh', 'rejected-access'] as const)(
      'is saved by the second try of the %s caller that starts the refresh',
      async (caller) => {
        const held = holdRefresh(caller, 1)
        const first = held.refresh()
        expect(await held.isBlockedAfterRestart()).toBe(true)

        held.response.resolve(reply())
        expect((await first).status).toBe('found')
        expect(held.request).toHaveBeenCalledTimes(1)
      }
    )

    it.each(['fresh', 'rejected-access'] as const)(
      'is saved by a joining %s caller after both tries of the first caller fail',
      async (caller) => {
        const held = holdRefresh(caller, 2)
        const first = held.refresh()
        expect(await held.isBlockedAfterRestart()).toBe(false)
        const joined = held.refresh()
        expect(await held.isBlockedAfterRestart()).toBe(true)

        held.response.resolve(reply())
        const results = await Promise.all([first, joined])
        expect(results.map((result) => result.status)).toEqual(['found', 'found'])
        expect(held.request).toHaveBeenCalledTimes(1)
        expect(storedRefreshToken()).toBe('rotated')
      }
    )
  })

  it('discards a console ticket returned after signing in again to the same profile', async () => {
    vi.stubEnv('ORCA_CLOUD_API_URL', 'https://auth.example.test')
    vi.stubEnv('ORCA_CLOUD_CLIENT_ID', 'desktop')
    vi.stubEnv('ORCA_CLOUD_DEV_AUTH', undefined)
    vi.stubEnv('ORCA_CLOUD_CONSOLE_URL', undefined)
    const opened: string[] = []
    const open = async (url: string) => {
      opened.push(url)
    }
    const ticket = 'https://auth.example.test/console/ticket?t=test'
    const issue = vi.fn<typeof fetch>().mockImplementation(async () => {
      signInAs(exchangeFor('user-a', 'replacement'))
      return Response.json({ url: ticket })
    })
    await openOrcaCloudConsole(userDataPath, 'home', open, issue)
    expect(storedRefreshToken()).toBe('replacement')
    expect(opened).toEqual(['https://auth.example.test/console'])
    const fresh = 'https://auth.example.test/console/ticket?t=fresh'
    issue.mockResolvedValueOnce(Response.json({ url: fresh }))
    await openOrcaCloudConsole(userDataPath, 'home', open, issue)
    expect(opened.at(-1)).toBe(fresh)
  })

  it('does not replay a rejected write under a new sign-in to the same cloud profile', async () => {
    const active = ensureActiveOrcaProfile(userDataPath)
    const write = runWithFreshOrcaCloudSession(config, active, userDataPath, async (session) => {
      if (session.accessToken === 'access-a-token') {
        signInAs(exchangeFor('user-a', 'replacement'))
        throw new OrcaCloudRequestError(401)
      }
      return session.accessToken
    })
    await expect(write).rejects.toThrow('stale_cloud_session_mutation')
    expect(storedRefreshToken()).toBe('replacement')
  })

  it('does not replay an org change under a new sign-in to the same cloud profile', async () => {
    const rejected = Promise.withResolvers<Response>()
    let serverOrg = 'original'
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      if (new Headers(init.headers).get('authorization') === 'Bearer access-a-token') {
        return rejected.promise
      }
      serverOrg = 'other'
      const { cloud, capabilities } = exchangeFor('user-a', 'replacement')
      return Response.json({ cloud: { ...cloud, activeOrgId: serverOrg }, capabilities })
    })
    const selection = selectCloudOrg({
      config: { ...config, orgEndpoint: 'https://auth.example.test/org' },
      active: ensureActiveOrcaProfile(userDataPath),
      userDataPath,
      orgId: 'other'
    })
    signInAs(exchangeFor('user-a', 'replacement'))
    rejected.resolve(Response.json({ error: 'invalid_token' }, { status: 401 }))
    await expect(selection).rejects.toThrow('stale_cloud_session_mutation')
    expect(serverOrg).toBe('original')
    expect(storedRefreshToken()).toBe('replacement')
  })

  it('does not retry an old operation under a different cloud profile of the same user', async () => {
    const active = ensureActiveOrcaProfile(userDataPath)
    const next = exchangeFor('user-a', 'replacement')
    next.cloud.cloudProfileId = 'another-profile'
    signInAs(next)
    await expect(
      refreshAfterRejectedAccessToken(
        config,
        active,
        userDataPath,
        sessionFromExchange(exchangeFor('user-a', 'a-token'))
      )
    ).rejects.toThrow('stale_cloud_session_mutation')
    expect(storedRefreshToken()).toBe('replacement')
  })

  it('asks for a sign-in when a 401 lands after sign-out, without sending the token', async () => {
    const fetchRefresh = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchRefresh)
    const active = ensureActiveOrcaProfile(userDataPath)
    signOutCloudSession(profileId, userDataPath)
    await expect(
      refreshAfterRejectedAccessToken(
        config,
        active,
        userDataPath,
        sessionFromExchange(exchangeFor('user-a', 'a-token'))
      )
    ).resolves.toEqual({ status: 'reconnect-required' })
    expect(fetchRefresh).not.toHaveBeenCalled()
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
