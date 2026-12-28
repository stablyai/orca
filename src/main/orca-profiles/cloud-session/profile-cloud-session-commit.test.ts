import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore, type SecretSealing } from '../../../shared/secure-storage/secret-store'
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
import { OrcaAccountAvatarStore } from '../orca-account-avatar'
import { OrcaAccountService } from '../orca-account-service'
import { linkOrcaProfileToCloud } from '../cloud-auth/profile-cloud-index'
import { agentCliPolicy } from '../../../shared/updater/agent-cli-update-mode'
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
import { getOrcaCloudSessionPath, saveOrcaCloudSession } from './profile-cloud-session-store'
import { getOrcaProfileIndexPath } from '../profile-storage-paths'
import {
  createLocalOrcaProfile,
  ensureActiveOrcaProfile,
  readProfileIndex,
  setActiveOrcaProfile
} from '../profile-index-store'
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

  function avatarStore(onAfterSignOut?: () => void) {
    vi.stubEnv('ORCA_CLOUD_API_URL', 'https://auth.example.test')
    vi.stubEnv('ORCA_CLOUD_CLIENT_ID', 'client-sample')
    const account = new OrcaAccountService({
      openBrowser: async () => {},
      userDataPath: () => userDataPath,
      hooks: { onAfterSignOut },
      accountBoundLinks: { profileId: () => profileId, refusal: () => null }
    })
    const session = () => account.avatarWriteSession()
    const open = () =>
      new OrcaAccountAvatarStore(
        session,
        () => userDataPath,
        () => true
      )
    const store = open()
    const version = async () => {
      const current = await store.read()
      if (!current) {
        throw new Error('Expected a connected account')
      }
      return current.version
    }
    const begin = async () => {
      const id = await store.begin(await version())
      if (!id) {
        throw new Error('Expected an avatar selection')
      }
      return id
    }
    return { account, store, open, version, begin }
  }

  const png =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAYAAADDPmHLAAAAVklEQVR4Ae3BMQEAAADCIPunXg0PYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHAgAI8AAYHUSOsAAAAASUVORK5CYII='

  it('keeps the picture when an old reset or selection arrives after same-account sign-in', async () => {
    const { store, begin, version, open } = avatarStore()
    expect(await store.save(await begin(), png)).toBe(true)
    const stale = await version()
    const oldSelection = await begin()
    await expect(commit(exchangeFor('user-a', 'a-next'))).resolves.toMatchObject({
      status: 'committed'
    })
    expect(await store.save(oldSelection, png)).toBe(false)
    const fresh = await begin()
    expect(await store.reset(stale)).toBe(false)
    expect((await open().read())?.src).toBe(png)
    expect(await store.save(fresh, png)).toBe(true)
    expect(await store.save(await begin(), 'data:image/png;base64,invalid')).toBe(false)
    expect((await open().read())?.src).toBe(png)
    await commit(exchangeFor('user-b', 'b-token'))
    expect((await store.read())?.src).toBeNull()
    await commit(exchangeFor('user-a', 'a-again'))
    expect((await store.read())?.src).toBe(png)
  })

  it('orders selections and resets across windows without letting an old selection undo a reset', async () => {
    const { store, begin, version, open } = avatarStore()
    const previous = await version()
    const first = await begin()
    const second = await begin()
    expect(await store.save(first, png)).toBe(false)
    expect(await store.save(second, png)).toBe(true)
    expect(await store.reset(previous)).toBe(false)
    const pending = await begin()
    expect(await store.reset(await version())).toBe(true)
    expect(await store.save(pending, png)).toBe(false)
    expect((await open().read())?.src).toBeNull()
  })

  it('clears interrupted writes for only this account on restart and reset', async () => {
    const { store, begin, version, open } = avatarStore()
    expect(await store.save(await begin(), png)).toBe(true)
    const directory = join(userDataPath, 'account-avatars')
    const [picture] = await readdir(directory)
    const suffix = '.11111111-1111-4111-8111-111111111111.tmp'
    const staged = join(directory, picture + suffix)
    const unrelated = `other.png${suffix}`
    await writeFile(staged, png)
    await writeFile(join(directory, unrelated), png)
    expect((await open().read())?.src).toBe(png)
    expect((await readdir(directory)).sort()).toEqual([picture, unrelated].sort())
    const current = await version()
    await writeFile(staged, png)
    expect(await store.reset(current)).toBe(true)
    expect(await readdir(directory)).toEqual([unrelated])
  })

  it('cancels a save during staging and a queued reset if the same account reconnects', async () => {
    const { store, begin, version, open } = avatarStore()
    expect(await store.save(await begin(), png)).toBe(true)
    const previous = await version()
    const pending = store.save(await begin(), png)
    const reset = store.reset(previous)
    // Let the queued save start its filesystem work before the synchronous session exchange.
    await Promise.resolve()
    await expect(commit(exchangeFor('user-a', 'a-fresh'))).resolves.toMatchObject({
      status: 'committed'
    })
    expect(await pending).toBe(false)
    expect(await reset).toBe(false)
    expect((await open().read())?.src).toBe(png)
  })

  it('allows a selection to finish across a dev refresh but not a new login', async () => {
    vi.stubEnv('ORCA_CLOUD_DEV_AUTH', '1')
    vi.stubEnv('ORCA_CLOUD_DEV_USER_ID', 'user-a')
    const { account, store, begin } = avatarStore()
    const pending = await begin()
    expect((await account.refreshAuth()).status).toBe('refreshed')
    expect(await store.save(pending, png)).toBe(true)
    const stale = await begin()
    expect((await account.connect()).status).toBe('connected')
    expect(await store.save(stale, png)).toBe(false)
  })

  it('clears local access before a failed switch or overlapping sign-out can interrupt logout', async () => {
    const { account, store, begin, version, open } = avatarStore()
    expect(await store.save(await begin(), png)).toBe(true)
    const previous = await version()
    const pending = await begin()
    const leave = Promise.withResolvers<void>()
    left.mockImplementationOnce(async () => leave.promise)
    const other = await createLocalOrcaProfile({ name: 'Other' }, userDataPath)
    const first = account.signOut()
    expect(existsSync(getOrcaCloudSessionPath(profileId, userDataPath))).toBe(false)
    const index = readProfileIndex(getOrcaProfileIndexPath(userDataPath))
    expect(index?.profiles.find((profile) => profile.id === profileId)?.kind).toBe('local')
    const blockedIndex = `${getOrcaProfileIndexPath(userDataPath)}.tmp`
    mkdirSync(blockedIndex)
    try {
      expect(() => setActiveOrcaProfile(other.profile.id, userDataPath)).toThrow(
        /EISDIR|EPERM|EACCES/
      )
    } finally {
      rmSync(blockedIndex, { recursive: true })
    }
    expect(account.getAuthStatus().activeProfileId).toBe(profileId)
    expect(account.avatarWriteSession()).toBeNull()
    await expect(account.signOut()).resolves.toMatchObject({ auth: { state: 'local' } })
    expect(account.avatarWriteSession()).toBeNull()
    expect(await store.begin(previous)).toBeNull()
    expect(await store.save(pending, png)).toBe(false)
    expect(await store.reset(previous)).toBe(false)
    leave.resolve()
    await expect(first).resolves.toMatchObject({ status: 'signed-out', auth: { state: 'local' } })
    expect(storedRefreshToken()).toBeNull()
    expect(linkedUserId()).toBeUndefined()
    expect(await open().read()).toBeNull()
    expect(await store.reset(previous)).toBe(false)
    await commit(exchangeFor('user-a', 'a-returned'))
    expect((await open().read())?.src).toBe(png)
    expect(await store.reset(await version())).toBe(true)
  })

  it('ignores a stale token revocation during explicit sign-out', async () => {
    const { account, store } = avatarStore()
    const leave = Promise.withResolvers<void>()
    left.mockImplementationOnce(async () => leave.promise)
    const pending = account.signOut()
    const session = sessionFromExchange(exchangeFor('user-a', 'a-token'))
    expect(signOutRevokedCloudSession(profileId, userDataPath, session)).toBe(false)
    leave.resolve()
    await expect(pending).resolves.toMatchObject({ status: 'signed-out', auth: { state: 'local' } })
    expect(linkedUserId()).toBeUndefined()
    expect(await store.read()).toBeNull()
  })

  it('finishes sign-out on the original profile without touching the newly active login', async () => {
    const { account, store, begin } = avatarStore()
    expect(await store.save(await begin(), png)).toBe(true)
    const other = await createLocalOrcaProfile({ name: 'Other' }, userDataPath)
    const leave = Promise.withResolvers<void>()
    left.mockImplementationOnce(async () => leave.promise)
    const pending = account.signOut()
    setActiveOrcaProfile(other.profile.id, userDataPath)
    const replacement = exchangeFor('user-b', 'b-token')
    signInCloudSession(other.profile.id, userDataPath, replacement)
    linkOrcaProfileToCloud(other.profile.id, replacement.cloud, userDataPath)
    expect(storedRefreshToken()).toBeNull()
    expect(linkedUserId()).toBe('user-b')
    expect(await store.read()).toBeNull()
    leave.resolve()
    await expect(pending).resolves.toMatchObject({
      status: 'signed-out',
      activeProfileId: other.profile.id,
      auth: { state: 'connected', cloud: { userId: 'user-b' } }
    })
    await expect(account.signOut()).resolves.toMatchObject({ status: 'account-changed' })
    await expect(account.signOut({ expectedUserId: 'user-b' })).resolves.toMatchObject({
      status: 'account-changed'
    })
    expect(linkedUserId()).toBe('user-b')
    setActiveOrcaProfile(profileId, userDataPath)
    expect(linkedUserId()).toBeUndefined()
    expect(await store.read()).toBeNull()
  })

  it('keeps local sign-out effective if remote cleanup fails', async () => {
    const { account, store, begin } = avatarStore()
    const pending = await begin()
    left.mockRejectedValueOnce(new Error('offline'))
    client.revokeOrcaCloudSession.mockRejectedValueOnce(new Error('offline'))
    await expect(account.signOut()).resolves.toMatchObject({ auth: { state: 'local' } })
    expect(await revokedTokens()).toEqual(['a-token'])
    expect(await store.save(pending, png)).toBe(false)
    expect(await store.read()).toBeNull()
  })

  it('still revokes the captured session if unlinking fails and allows a retry', async () => {
    const { account, store } = avatarStore()
    cleanup.failBeforeIndex = true
    await expect(account.signOut()).rejects.toThrow('EIO')
    expect(await revokedTokens()).toEqual(['a-token'])
    expect(await store.read()).toBeNull()
    cleanup.failBeforeIndex = false
    await expect(account.signOut()).resolves.toMatchObject({ auth: { state: 'local' } })
  })

  it('rejects stale avatar writes after reauthentication and revocation', async () => {
    let localState: string | undefined
    const { account } = avatarStore(() => {
      localState = getCurrentOrcaProfileAuthStatus(userDataPath).state
    })
    const original = account.avatarWriteSession()
    expect(original).toMatchObject({ userId: 'user-a', signInOrigin: 'https://auth.example.test' })
    const leave = Promise.withResolvers<void>()
    left.mockImplementationOnce(async () => leave.promise)
    const pending = account.signOut()
    expect(localState).toBe('local')
    const replacement = exchangeFor('user-a', 'a-new')
    await expect(commit(replacement)).resolves.toMatchObject({ status: 'committed' })
    const next = account.avatarWriteSession()
    expect(next).toMatchObject({ userId: 'user-a' })
    expect(next?.generation).not.toBe(original?.generation)
    leave.resolve()
    await pending
    expect(account.avatarWriteSession()).toEqual(next)
    signOutRevokedCloudSession(profileId, userDataPath, sessionFromExchange(replacement))
    expect(account.getAuthStatus().state).toBe('reconnect-required')
    expect(account.avatarWriteSession()).toBeNull()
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
