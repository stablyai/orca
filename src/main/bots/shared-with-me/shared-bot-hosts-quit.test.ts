// The agents kept here outlive a quit: a stop drops every read, one already out included, and a
// "signed out" answer clears them only when no account is signed in, never because the connector is
// fenced for quitting or the cloud is unreachable.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SharedBotHostsState } from '#shared/bots/shared-with-me/shared-bot-hosts'
import { ORCA_CLOUD_TEAM_SHARING_FLAG } from '#shared/orca-profiles/orca-cloud-capabilities'
import { createDefaultLocalOrcaProfile } from '#shared/orca-profiles/orca-profiles'
import { setSharedHosts } from '#shared/remote-runtime/pairing/shared-host-keys'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import { registerSharedBotHostsHandlers } from '../../ipc/shared-bot-hosts'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { publishRuntimeEnvironmentDiagnostics } from '../../runtime/environments/status/runtime-environment-diagnostics-broadcast'
import {
  fenceMainProcessCloudOnQuit,
  isMainProcessCloudFenced,
  setMainProcessSharedBotHosts
} from '../../startup/cloud-startup/cloud-lifecycle'
import { setSharedHostsOwner } from './runtime-environment-shared-hosts'
import { SharedBotHosts } from './shared-bot-hosts'
import {
  newSharedBotHostEntry,
  SHARED_BOT_HOSTS_FILENAME,
  SharedBotHostStore
} from './shared-bot-host-store'
import type { MineShare } from './shared-bot-pairing'
import type { SharedBotsCloud } from './shared-bots-cloud'

const mockWindows: {
  webContents: {
    isDestroyed: () => boolean
    send: (c: string, p: SharedBotHostsState) => void
  }
}[] = []
vi.mock('electron', () => ({
  ipcMain: {
    handle: () => {},
    removeHandler: () => {}
  },
  BrowserWindow: { getAllWindows: () => mockWindows }
}))

const dirs: string[] = []
const cleanups: (() => void)[] = []
let savedTestSwitch: string | undefined

beforeEach(() => {
  savedTestSwitch = process.env.ORCA_TEST_TEAM_SHARING
  delete process.env.ORCA_TEST_TEAM_SHARING
  mockWindows.length = 0
})

afterEach(() => {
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

const accepted: MineShare = {
  shareId: 'share-1',
  botId: 'bot-1',
  botName: 'Ivy',
  ownerName: 'Jinwoo Hong',
  hostOnline: false,
  state: 'ready',
  held: []
}

type MineAnswer = Awaited<ReturnType<SharedBotsCloud['mine']>>
const SIGNED_OUT: MineAnswer = { ok: false, status: 401, error: 'signed_out', retryAfterMs: null }

/** A computer that accepted `accepted` before, over a cloud whose list read answers `mine`. */
async function kept(mine: () => Promise<MineAnswer>, account: () => string | null = () => 'ada') {
  const dir = mkdtempSync(join(tmpdir(), 'shared-bot-quit-'))
  dirs.push(dir)
  const store = new SharedBotHostStore(dir)
  await store.load()
  store.put({ ...newSharedBotHostEntry(accepted), acceptedAt: 500 })
  await store.flushed()
  // What a relaunch pairs as: the share, its environment id and this device's keys.
  const file = () => {
    const saved: { shares: { shareId: string; environmentId: string; deviceKey: unknown }[] } =
      JSON.parse(readFileSync(join(dir, SHARED_BOT_HOSTS_FILENAME), 'utf8'))
    return saved.shares.map(({ shareId, environmentId, deviceKey }) => ({
      shareId,
      environmentId,
      deviceKey
    }))
  }
  const before = file()
  const cloud: SharedBotsCloud = {
    mine,
    accept: async () => ({ ok: true, value: { status: 'queued' } }),
    decline: async () => ({ ok: true, value: { status: 'declined' } }),
    hold: async () => ({ ok: true, value: { status: 'held' } })
  }
  const service = new SharedBotHosts({
    userDataPath: dir,
    account,
    cloud: () => cloud,
    publish: () => {},
    now: () => 1_000
  })
  return { service, file, before }
}

describe('the agents kept on this computer', () => {
  it('stay as they are when Orca quits with a read still out', async () => {
    let answer: (value: MineAnswer) => void = () => {}
    const { service, file, before } = await kept(
      () => new Promise<MineAnswer>((resolve) => (answer = resolve))
    )
    const read = service.refresh()
    await new Promise((resolve) => setImmediate(resolve))
    service.stop()
    // The fenced connector answers the read that was out as signed out.
    answer(SIGNED_OUT)
    await read
    await service.flushed()
    expect(before).toHaveLength(1)
    expect(file()).toEqual(before)
  })

  it('stay when the connector refuses as signed out while the account is still signed in', async () => {
    const { service, file, before } = await kept(async () => SIGNED_OUT)
    await service.refresh()
    service.stop()
    await service.flushed()
    expect(file()).toEqual(before)
  })

  it('stay when the cloud is unreachable or failing', async () => {
    const { service, file, before } = await kept(async () => ({
      ok: false,
      status: 503,
      error: 'unavailable',
      retryAfterMs: null
    }))
    await service.refresh()
    service.stop()
    await service.flushed()
    expect(file()).toEqual(before)
  })

  it('go when the account signs out', async () => {
    let account: string | null = 'ada'
    const { service } = await kept(
      async () => SIGNED_OUT,
      () => account
    )
    account = null
    await service.refresh()
    service.stop()
    await service.flushed()
    expect(service.store.list()).toEqual([])
  })

  it('never publishes an empty list to open windows when fenced to quit with a live link', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shared-bot-quit-fence-'))
    dirs.push(dir)
    const store = new SharedBotHostStore(dir)
    await store.load()
    const entry = { ...newSharedBotHostEntry(accepted), account: 'ada', acceptedAt: 500 }
    store.put(entry)
    await store.flushed()

    const cloudIdentity = {
      userId: 'ada',
      cloudProfileId: 'cp-ada',
      email: 'ada@example.test',
      linkedAt: 1
    }
    const profile = {
      ...createDefaultLocalOrcaProfile(1),
      kind: 'cloud-linked' as const,
      cloud: cloudIdentity
    }
    const finish = initializeActiveTeamProfile(dir, profile)
    const capabilities = {
      flags: { [ORCA_CLOUD_TEAM_SHARING_FLAG]: true },
      refreshedAt: 1,
      receivedAt: 1,
      refreshedAtSource: 'server' as const
    }
    finish({
      identity: cloudIdentity,
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresAt: 9e15,
      capabilities
    })
    observeActiveTeamSession(dir, profile.id, { identity: cloudIdentity, capabilities })

    const published: SharedBotHostsState[] = []
    mockWindows.push({
      webContents: {
        isDestroyed: () => false,
        send: (channel, payload) => {
          if (channel === 'sharedBotHosts:changed') {
            published.push(payload)
          }
        }
      }
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: desktop handlers only read these ConnectorCloud members.
    const cloud = {
      signedInAccount: () => (isMainProcessCloudFenced() ? null : 'ada'),
      isSigningOut: () => false,
      onAccountSwitched: () => {},
      origin: () => 'https://cloud.example',
      invites: { up: false, listen: () => () => true, releaseShares: () => {} },
      readShares: async () => ({
        ok: false,
        status: 503,
        error: 'unavailable',
        retryAfterMs: null
      }),
      call: async () => ({ ok: false, status: 503, error: 'unavailable', retryAfterMs: null })
    } as unknown as ConnectorCloud

    const hosts = registerSharedBotHostsHandlers({
      userDataPath: dir,
      cloud: () => cloud,
      isFenced: isMainProcessCloudFenced,
      homes: { folderWorkspaceIds: () => [], deleteFolderWorkspace: async () => {} },
      phoneSharesChanged: () => {},
      ownAgents: () => ({ bots: [], hostKey: null }),
      onOwnKeyReady: () => {}
    })
    cleanups.push(() => hosts.stop())
    setMainProcessSharedBotHosts(hosts)

    await hosts.ready()
    expect(hosts.state().hosts).toMatchObject([{ shareId: 'share-1' }])

    // Transition the link to live so stop() publishes when closing it.
    publishRuntimeEnvironmentDiagnostics({
      environmentId: entry.environmentId,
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
    expect(published.at(-1)?.hosts).toMatchObject([{ shareId: 'share-1', link: 'live' }])

    published.length = 0
    fenceMainProcessCloudOnQuit()

    expect(isMainProcessCloudFenced()).toBe(true)
    expect(published.length).toBeGreaterThan(0)
    expect(published.every((state) => state.hosts.length === 1)).toBe(true)
    expect(published.at(-1)?.hosts).toMatchObject([{ shareId: 'share-1', link: 'unpaired' }])
  })
})
