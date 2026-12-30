import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodePngRgba } from '../browser/cdp/commands/cdp-png-codec'
import { getOrcaCloudAuthConfig } from './cloud-auth/profile-cloud-auth-config'
import type * as ProfileCloudClient from './cloud-auth/profile-cloud-client'
import { beginCloudConnectAttempt } from './cloud-auth/profile-cloud-connect-attempts'
import { linkOrcaProfileToCloud } from './cloud-auth/profile-cloud-index'
import { commitExchangedCloudSession } from './cloud-session/profile-cloud-session-commit'
import type { OrcaCloudSessionExchangeResponse } from './cloud-session/profile-cloud-session-exchange'
import {
  sessionFromExchange,
  signInCloudSession,
  signOutRevokedCloudSession
} from './cloud-session/profile-cloud-session-owner'
import { OrcaAccountAvatarStore } from './orca-account-avatar'
import { OrcaAccountService } from './orca-account-service'
import {
  createLocalOrcaProfile,
  ensureActiveOrcaProfile,
  setActiveOrcaProfile
} from './profile-index-store'
import { getOrcaProfileIndexPath } from './profile-storage-paths'

const left = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../phone-account-access/leave-account', () => ({ leaveAccount: left }))
vi.mock('./cloud-auth/profile-cloud-client', async (importOriginal) => ({
  ...(await importOriginal<typeof ProfileCloudClient>()),
  revokeOrcaCloudSession: async () => {}
}))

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

describe('local account pictures', () => {
  let userDataPath: string
  let profileId: string

  function commit(exchange: OrcaCloudSessionExchangeResponse) {
    const auth = getOrcaCloudAuthConfig()
    if (!auth.configured) {
      throw new Error(auth.setupMessage)
    }
    return commitExchangedCloudSession({
      config: auth.config,
      profileId,
      userDataPath,
      attempt: beginCloudConnectAttempt(),
      exchange
    })
  }

  beforeEach(() => {
    vi.stubEnv('ORCA_CLOUD_API_URL', 'https://auth.example.test')
    vi.stubEnv('ORCA_CLOUD_CLIENT_ID', 'client-sample')
    left.mockReset()
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-avatar-'))
    profileId = ensureActiveOrcaProfile(userDataPath).profile.id
    const exchange = exchangeFor('user-a', 'a-token')
    signInCloudSession(profileId, userDataPath, exchange)
    linkOrcaProfileToCloud(profileId, exchange.cloud, userDataPath)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  function avatarStore() {
    const account = new OrcaAccountService({
      openBrowser: async () => {},
      userDataPath: () => userDataPath,
      accountBoundLinks: { profileId: () => profileId, refusal: () => null }
    })
    const session = () => account.avatarWriteSession()
    const canDecode = (bytes: Buffer) => {
      try {
        decodePngRgba(bytes)
        return true
      } catch {
        return false
      }
    }
    const open = () => new OrcaAccountAvatarStore(session, () => userDataPath, canDecode)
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
    expect(await store.save(await begin(), png.slice(0, -32))).toBe(false)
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

  it('hides the saved picture on sign-out and restores it only after signing back in', async () => {
    const { account, store, begin, version, open } = avatarStore()
    expect(await store.save(await begin(), png)).toBe(true)
    const previous = await version()

    await expect(account.signOut()).resolves.toMatchObject({
      status: 'signed-out',
      auth: { state: 'local' }
    })
    expect(await store.read()).toBeNull()
    expect(await open().read()).toBeNull()

    await expect(commit(exchangeFor('user-a', 'a-returned'))).resolves.toMatchObject({
      status: 'committed'
    })
    expect((await open().read())?.src).toBe(png)
    expect(await store.reset(previous)).toBe(false)
    expect(await store.reset(await version())).toBe(true)
    expect((await open().read())?.src).toBeNull()
  })

  it('blocks avatar changes while one sign-out is pending and another fails', async () => {
    const { account, store, begin, version } = avatarStore()
    expect(await store.save(await begin(), png)).toBe(true)
    const previous = await version()
    const pending = await begin()
    const leave = Promise.withResolvers<void>()
    left.mockImplementationOnce(async () => leave.promise).mockRejectedValueOnce(new Error('EIO'))
    const other = await createLocalOrcaProfile({ name: 'Other' }, userDataPath)
    const first = account.signOut()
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
    await expect(account.signOut()).rejects.toThrow('EIO')
    expect(account.avatarWriteSession()).toBeNull()
    expect(await store.begin(previous)).toBeNull()
    expect(await store.save(pending, png)).toBe(false)
    expect(await store.reset(previous)).toBe(false)
    leave.reject(new Error('EIO'))
    await expect(first).rejects.toThrow('EIO')
  })

  it('hides the picture from a window serving a different profile', async () => {
    const { store, begin, version } = avatarStore()
    expect(await store.save(await begin(), png)).toBe(true)
    const previous = await version()
    const pending = await begin()
    const other = await createLocalOrcaProfile({ name: 'Other' }, userDataPath)
    setActiveOrcaProfile(other.profile.id, userDataPath)
    const replacement = exchangeFor('user-b', 'b-token')
    signInCloudSession(other.profile.id, userDataPath, replacement)
    linkOrcaProfileToCloud(other.profile.id, replacement.cloud, userDataPath)
    expect(await store.read()).toBeNull()
    expect(await store.save(pending, png)).toBe(false)
    expect(await store.reset(previous)).toBe(false)
  })

  it('rejects stale avatar writes after reauthentication and revocation', async () => {
    const { account, store, begin } = avatarStore()
    const selection = await begin()
    const original = account.avatarWriteSession()
    expect(original).toMatchObject({ userId: 'user-a', signInOrigin: 'https://auth.example.test' })
    const leave = Promise.withResolvers<void>()
    left.mockImplementationOnce(async () => leave.promise)
    const pending = account.signOut()
    expect(await store.read()).toBeNull()
    const replacement = exchangeFor('user-a', 'a-new')
    await expect(commit(replacement)).resolves.toMatchObject({ status: 'committed' })
    const next = account.avatarWriteSession()
    expect(next).toMatchObject({ userId: 'user-a' })
    expect(next?.generation).not.toBe(original?.generation)
    leave.resolve()
    await pending
    expect(account.avatarWriteSession()).toEqual(next)
    expect(await store.save(selection, png)).toBe(false)
    expect(await store.save(await begin(), png)).toBe(true)
    signOutRevokedCloudSession(profileId, userDataPath, sessionFromExchange(replacement))
    expect(account.getAuthStatus().state).toBe('reconnect-required')
    expect(account.avatarWriteSession()).toBeNull()
  })
})
