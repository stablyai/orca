// Desktop shared agents are isolated to the signed-in account: restarting without a sign-out and
// signing in as another account never exposes the previous account's cached shared agents, even
// while Orca Cloud's share list fails, while same-account offline reads stay intact.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SharedBotHostsState } from '#shared/bots/shared-with-me/shared-bot-hosts'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '#shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import { ORCA_CLOUD_TEAM_SHARING_FLAG } from '#shared/orca-profiles/orca-cloud-capabilities'
import { createDefaultLocalOrcaProfile } from '#shared/orca-profiles/orca-profiles'
import {
  listSharedHostEnvironments,
  setSharedHosts,
  sharedHostKey
} from '#shared/remote-runtime/pairing/shared-host-keys'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import {
  newSharedBotHostEntry,
  SHARED_BOT_HOSTS_FILENAME,
  SharedBotHostStore
} from '../bots/shared-with-me/shared-bot-host-store'
import { setSharedHostsOwner } from '../bots/shared-with-me/runtime-environment-shared-hosts'
import * as relayLink from '../runtime/environments/connections/runtime-environment-relay-link'
import * as requestConnections from '../runtime/environments/connections/runtime-environment-request-connections'
import { publishRuntimeEnvironmentDiagnostics } from '../runtime/environments/status/runtime-environment-diagnostics-broadcast'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'
import { registerSharedBotHostsHandlers } from './shared-bot-hosts'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
const mockWindows: {
  webContents: {
    isDestroyed: () => boolean
    send: (channel: string, payload: SharedBotHostsState) => void
  }
}[] = []
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    },
    removeHandler: (channel: string) => {
      handlers.delete(channel)
    }
  },
  BrowserWindow: { getAllWindows: () => mockWindows }
}))

const AWAY = { ok: false, status: 503, error: 'unavailable', retryAfterMs: null } as const
const EMPTY_ON = { hosts: [], sharing: true, requests: [] }
const HOST_KEY = Buffer.from(NODE_PAIRED_E2EE_PRIMITIVES.generateKeyPair().publicKey).toString(
  'base64'
)

const dirs: string[] = []
const cleanups: (() => void)[] = []
let savedTestSwitch: string | undefined

const savedFile = (dir: string): string =>
  readFileSync(join(dir, SHARED_BOT_HOSTS_FILENAME), 'utf8')

function watchPublished(): SharedBotHostsState[] {
  const published: SharedBotHostsState[] = []
  mockWindows.push({
    webContents: {
      isDestroyed: () => false,
      send: (ch, payload) => {
        if (ch === 'sharedBotHosts:changed') {
          published.push(payload)
        }
      }
    }
  })
  return published
}

beforeEach(() => {
  savedTestSwitch = process.env.ORCA_TEST_TEAM_SHARING
  delete process.env.ORCA_TEST_TEAM_SHARING
  handlers.clear()
  mockWindows.length = 0
})

afterEach(() => {
  vi.restoreAllMocks()
  cleanups.splice(0).forEach((cleanup) => cleanup())
  setSharedHosts(null)
  setSharedHostsOwner(null)
  if (savedTestSwitch !== undefined) {
    process.env.ORCA_TEST_TEAM_SHARING = savedTestSwitch
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-shared-bot-hosts-'))
  dirs.push(dir)
  return dir
}

function openAccount(dir: string, userId: string | null, sharingOn = true): void {
  const cloud = userId
    ? { userId, cloudProfileId: `cp-${userId}`, email: `${userId}@example.test`, linkedAt: 1 }
    : undefined
  const profile = {
    ...createDefaultLocalOrcaProfile(1),
    kind: userId ? ('cloud-linked' as const) : ('local' as const),
    ...(cloud ? { cloud } : {})
  }
  const capabilities = {
    flags: { [ORCA_CLOUD_TEAM_SHARING_FLAG]: sharingOn },
    refreshedAt: 1,
    receivedAt: 1,
    refreshedAtSource: 'server' as const
  }
  initializeActiveTeamProfile(
    dir,
    profile
  )(
    cloud
      ? {
          identity: cloud,
          accessToken: 'access',
          refreshToken: 'refresh',
          expiresAt: 9e15,
          capabilities
        }
      : undefined
  )
  observeActiveTeamSession(dir, profile.id, cloud ? { identity: cloud, capabilities } : undefined)
}

function markRefused(hosts: ReturnType<typeof registerDesktop>['hosts']): void {
  hosts.held.applyMine(
    [
      {
        shareId: 'share-a1',
        botId: 'bot-a1',
        botName: 'Ivy',
        ownerName: 'Ada',
        hostOnline: false,
        state: 'ready',
        held: [{ clientMessageId: 'msg-1', state: 'not_sent' }]
      }
    ],
    1
  )
}

async function seedAccountAShare(
  dir: string,
  options: { withHeldMessage?: boolean; homeWorkspaceId?: string } = {}
): Promise<string> {
  const store = new SharedBotHostStore(dir)
  await store.load()
  const base = newSharedBotHostEntry({
    shareId: 'share-a1',
    botId: 'bot-a1',
    botName: 'Ivy',
    ownerName: 'Ada'
  })
  store.put({
    ...base,
    account: 'account-a',
    acceptedAt: 100,
    ...(options.homeWorkspaceId ? { homeWorkspaceId: options.homeWorkspaceId } : {}),
    ...(options.withHeldMessage
      ? {
          held: [
            { clientMessageId: 'msg-1', chat: { sessionId: 'sess-1' }, text: 'hello', sentAt: 100 }
          ]
        }
      : {}),
    offer: {
      v: 1,
      botId: 'bot-a1',
      deviceId: 'device-a1',
      hostPublicKeyB64: HOST_KEY,
      relay: {
        v: 1,
        directorUrl: 'https://director.example',
        cellUrl: 'https://cell.example',
        assignmentEpoch: 1,
        relayHostId: 'AbCdEf0123_-xyZ9',
        inviteToken: 'i'.repeat(43),
        e2eeFraming: 2,
        inviteExpiresAt: 1
      }
    }
  })
  await store.flushed()
  return base.environmentId
}

function registerDesktop(
  dir: string,
  options: {
    isFenced?: () => boolean
    isSigningOut?: () => boolean
    holdOk?: boolean
    readShares?: () => Promise<unknown>
    call?: () => Promise<unknown>
    homes?: {
      folderWorkspaceIds: () => string[]
      deleteFolderWorkspace: (id: string) => Promise<unknown>
    }
  } = {}
) {
  const switchListeners: ((account: string | null) => void)[] = []
  let holdCalls = 0
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: desktop shared hosts only read these members of ConnectorCloud.
  const cloud = {
    isSigningOut: options.isSigningOut ?? (() => false),
    onAccountSwitched: (listener: (account: string | null) => void) => {
      switchListeners.push(listener)
    },
    origin: () => 'https://cloud.example',
    invites: { up: false, listen: () => () => true, releaseShares: () => {} },
    readShares: options.readShares ?? (async () => AWAY),
    call: async () => {
      holdCalls += 1
      return options.call
        ? options.call()
        : options.holdOk
          ? { ok: true, value: { status: 'held' } }
          : AWAY
    }
  } as unknown as ConnectorCloud
  const hosts = registerSharedBotHostsHandlers({
    userDataPath: dir,
    cloud: () => cloud,
    isFenced: options.isFenced ?? (() => false),
    homes: options.homes ?? {
      folderWorkspaceIds: () => [],
      deleteFolderWorkspace: async () => {}
    },
    phoneSharesChanged: () => {},
    ownAgents: () => ({ bots: [], hostKey: null }),
    onOwnKeyReady: () => {}
  })
  cleanups.push(() => hosts.stop())
  const invoke = (channel: string, arg?: unknown): Promise<unknown> =>
    Promise.resolve(handlers.get(channel)!(null, arg))
  return {
    hosts,
    invoke,
    holdCalls: () => holdCalls,
    notifyAccountSwitched: (next: string | null) =>
      switchListeners.forEach((listener) => listener(next))
  }
}

describe('desktop shared agent account isolation', () => {
  it('hides cached shared agents of a prior account when another account signs in without sign-out and cloud fails', async () => {
    const dir = tempDir()
    const envId = await seedAccountAShare(dir, { homeWorkspaceId: 'old-home-a1' })
    const deletedHomes: string[] = []

    // Process restarts without sign-out; account B is now signed in while Orca Cloud fails (503).
    openAccount(dir, 'account-b', true)
    const { hosts, invoke } = registerDesktop(dir, {
      homes: {
        folderWorkspaceIds: () => ['old-home-a1'],
        deleteFolderWorkspace: async (id) => {
          deletedHomes.push(id)
        }
      }
    })

    expect(await invoke('sharedBotHosts:list')).toEqual(EMPTY_ON)
    expect(listSharedHostEnvironments()).toEqual([])
    expect(sharedHostKey(envId)).toBeNull()
    expect(hosts.phones.phoneShares().shares).toEqual([])

    await hosts.refresh()
    expect(await invoke('sharedBotHosts:list')).toEqual(EMPTY_ON)

    await vi.waitFor(() => expect(hosts.store.list()).toEqual([]))
    await hosts.flushed()
    expect(deletedHomes).toEqual(['old-home-a1'])
    expect(savedFile(dir)).not.toContain('share-a1')
  })

  it('blocks setSidebarOrder, sendAgain, and dialHeldNow on a foreign entry before startup cleanup removes it', async () => {
    const dir = tempDir()
    const envId = await seedAccountAShare(dir, { withHeldMessage: true })
    const fullSpy = vi
      .spyOn(relayLink, 'sharedHostFull')
      .mockReturnValue({ full: false, heldMs: 0 })
    const orderArg = { environmentId: envId, sidebarOrder: 2 }
    const sendArg = { environmentId: envId, clientMessageId: 'msg-1' }

    // Fence startup follow so startup cleanup has not deleted the foreign entry from the store yet.
    openAccount(dir, 'account-b', true)
    const foreign = registerDesktop(dir, { isFenced: () => true, holdOk: true })
    await foreign.hosts.ready()
    expect(foreign.hosts.store.list().map((entry) => entry.shareId)).toEqual(['share-a1'])
    markRefused(foreign.hosts)

    expect(await foreign.invoke('sharedBotHosts:setSidebarOrder', orderArg)).toBe(false)
    expect(foreign.hosts.store.get('share-a1')?.sidebarOrder).toBeUndefined()
    expect(await foreign.invoke('sharedBotHosts:sendAgain', sendArg)).toBe(false)
    expect(foreign.holdCalls()).toBe(0)
    await foreign.invoke('sharedBotHosts:dialHeldNow', { environmentId: envId })
    expect(fullSpy).not.toHaveBeenCalled()

    // Positive control: the owning account reaches all three operations on the exact same entry.
    openAccount(dir, 'account-a', true)
    const own = registerDesktop(dir, { isFenced: () => true, holdOk: true })
    await own.hosts.ready()
    markRefused(own.hosts)

    expect(await own.invoke('sharedBotHosts:setSidebarOrder', orderArg)).toBe(true)
    expect(own.hosts.store.get('share-a1')?.sidebarOrder).toBe(2)
    expect(await own.invoke('sharedBotHosts:sendAgain', sendArg)).toBe(true)
    expect(own.holdCalls()).toBe(1)
    await own.invoke('sharedBotHosts:dialHeldNow', { environmentId: envId })
    expect(fullSpy).toHaveBeenCalledWith(envId)
    await own.hosts.flushed()
  })

  it('closes the previous account connection, clears windows, and removes keys immediately on live A-to-B switch while cloud fails', async () => {
    const dir = tempDir()
    const envId = await seedAccountAShare(dir)
    const published = watchPublished()
    const closeSpy = vi.spyOn(requestConnections, 'closeRemoteRuntimeRequestConnection')

    openAccount(dir, 'account-a', true)
    const { hosts, invoke, notifyAccountSwitched } = registerDesktop(dir)
    expect(await invoke('sharedBotHosts:list')).toMatchObject({
      hosts: [{ shareId: 'share-a1', environmentId: envId }],
      sharing: true
    })
    publishRuntimeEnvironmentDiagnostics({
      environmentId: envId,
      transportGeneration: 1,
      diagnostics: {
        state: 'ready',
        pendingRequestCount: 0,
        subscriptionCount: 0,
        reconnectAttempt: 0,
        lastConnectedAt: 1_000,
        lastClose: null,
        lastError: null
      }
    })
    expect(published.at(-1)?.hosts).toMatchObject([{ shareId: 'share-a1', link: 'live' }])

    published.length = 0
    closeSpy.mockClear()

    // Live switch from A to B while Orca Cloud has been failing since launch.
    openAccount(dir, 'account-b', true)
    notifyAccountSwitched('account-b')
    await hosts.ready()
    await hosts.flushed()

    expect(closeSpy).toHaveBeenCalledWith(envId)
    expect(published.at(-1)?.hosts).toEqual([])
    expect(await invoke('sharedBotHosts:list')).toEqual(EMPTY_ON)
    const saved = savedFile(dir)
    expect(saved).not.toContain('share-a1')
    expect(saved).not.toContain('secretKeyB64')
  })

  it('keeps cached shared agents for the same signed-in account while cloud fails', async () => {
    const dir = tempDir()
    const envId = await seedAccountAShare(dir)
    const expected = { hosts: [{ shareId: 'share-a1', environmentId: envId }], sharing: true }

    openAccount(dir, 'account-a', true)
    const { hosts, invoke } = registerDesktop(dir)

    expect(await invoke('sharedBotHosts:list')).toMatchObject(expected)
    expect(listSharedHostEnvironments().map((env) => env.id)).toEqual([envId])

    await hosts.refresh()
    expect(await invoke('sharedBotHosts:list')).toMatchObject(expected)
  })

  it('shows nothing and preserves cached file when no account is signed in, keeps it on same-account sign-in, and wipes on sign-out', async () => {
    const dir = tempDir()
    const envId = await seedAccountAShare(dir)

    openAccount(dir, null)
    const { hosts, invoke, notifyAccountSwitched } = registerDesktop(dir)

    expect(await invoke('sharedBotHosts:list')).toEqual({ hosts: [], sharing: false, requests: [] })
    await hosts.flushed()
    expect(savedFile(dir)).toContain('share-a1')

    openAccount(dir, 'account-a', true)
    notifyAccountSwitched('account-a')
    await hosts.settled()
    await hosts.flushed()
    expect(await invoke('sharedBotHosts:list')).toMatchObject({
      hosts: [{ shareId: 'share-a1', environmentId: envId }],
      sharing: true
    })

    openAccount(dir, null)
    notifyAccountSwitched(null)
    await hosts.settled()
    await hosts.flushed()
    expect(savedFile(dir)).not.toContain('share-a1')
  })

  it('clears pending invitations on A-to-B switch under 503 and blocks accept and decline', async () => {
    const dir = tempDir()
    const published = watchPublished()
    let readResult: unknown = {
      ok: true,
      value: {
        v: 1,
        shares: [
          {
            shareId: 'share-inv-a1',
            botId: 'bot-inv-a1',
            botName: 'Nova',
            ownerName: 'Ada',
            hostOnline: false,
            state: 'needs-accept',
            held: []
          }
        ]
      }
    }
    openAccount(dir, 'account-a', true)
    const { hosts, invoke, holdCalls, notifyAccountSwitched } = registerDesktop(dir, {
      readShares: async () => readResult
    })
    await hosts.refresh()
    expect(await invoke('sharedBotHosts:list')).toMatchObject({
      requests: [{ shareId: 'share-inv-a1', botName: 'Nova' }]
    })

    readResult = AWAY
    published.length = 0
    openAccount(dir, 'account-b', true)
    expect(await invoke('sharedBotHosts:list')).toMatchObject({ requests: [] })
    expect(await invoke('sharedBotHosts:accept', { shareId: 'share-inv-a1' })).toBe(false)
    expect(await invoke('sharedBotHosts:decline', { shareId: 'share-inv-a1' })).toBe(false)

    notifyAccountSwitched('account-b')
    await hosts.settled()
    expect(published.at(-1)?.requests).toEqual([])
    expect(await invoke('sharedBotHosts:list')).toEqual(EMPTY_ON)
    expect(hosts.phones.phoneShares().requests).toEqual([])
    expect(await invoke('sharedBotHosts:accept', { shareId: 'share-inv-a1' })).toBe(false)
    expect(await invoke('sharedBotHosts:decline', { shareId: 'share-inv-a1' })).toBe(false)
    expect(holdCalls()).toBe(0)
  })

  it('does not resurrect a removed account share when an in-flight sendAgain completes after switching accounts', async () => {
    const dir = tempDir()
    const envId = await seedAccountAShare(dir, { withHeldMessage: true })
    let resolveHold: ((value: unknown) => void) | null = null
    openAccount(dir, 'account-a', true)
    const { hosts, invoke, notifyAccountSwitched } = registerDesktop(dir, {
      call: () => new Promise((resolve) => (resolveHold = resolve))
    })
    await hosts.ready()
    markRefused(hosts)

    const retrying = invoke('sharedBotHosts:sendAgain', {
      environmentId: envId,
      clientMessageId: 'msg-1'
    })
    await vi.waitFor(() => expect(resolveHold).not.toBeNull())
    openAccount(dir, 'account-b', true)
    notifyAccountSwitched('account-b')
    await hosts.settled()
    await hosts.flushed()
    expect(hosts.store.list()).toEqual([])

    resolveHold!({ ok: true, value: { status: 'held' } })
    expect(await retrying).toBe(false)
    await hosts.flushed()
    expect(hosts.store.list()).toEqual([])
    const saved = savedFile(dir)
    expect(saved).not.toContain('share-a1')
    expect(saved).not.toContain('secretKeyB64')
  })
})
