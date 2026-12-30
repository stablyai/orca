// Desktop shared agents are isolated to the signed-in account: restarting without a sign-out and
// signing in as another account never exposes the previous account's cached shared agents, even
// while Orca Cloud's share list fails, while same-account offline reads stay intact.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'
import { registerSharedBotHostsHandlers } from './shared-bot-hosts'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler)
    },
    removeHandler: (channel: string) => {
      handlers.delete(channel)
    }
  },
  BrowserWindow: { getAllWindows: () => [] }
}))

const AWAY = { ok: false, status: 503, error: 'unavailable', retryAfterMs: null } as const
const HOST_KEY = Buffer.from(NODE_PAIRED_E2EE_PRIMITIVES.generateKeyPair().publicKey).toString(
  'base64'
)

const dirs: string[] = []
const cleanups: (() => void)[] = []
let savedTestSwitch: string | undefined

beforeEach(() => {
  savedTestSwitch = process.env.ORCA_TEST_TEAM_SHARING
  delete process.env.ORCA_TEST_TEAM_SHARING
  handlers.clear()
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
  const finish = initializeActiveTeamProfile(dir, profile)
  finish(
    cloud
      ? {
          identity: cloud,
          accessToken: 'access',
          refreshToken: 'refresh',
          expiresAt: 9e15,
          capabilities: {
            flags: { [ORCA_CLOUD_TEAM_SHARING_FLAG]: sharingOn },
            refreshedAt: 1,
            receivedAt: 1,
            refreshedAtSource: 'server'
          }
        }
      : undefined
  )
  observeActiveTeamSession(
    dir,
    profile.id,
    cloud
      ? {
          identity: cloud,
          capabilities: {
            flags: { [ORCA_CLOUD_TEAM_SHARING_FLAG]: sharingOn },
            refreshedAt: 1,
            receivedAt: 1,
            refreshedAtSource: 'server'
          }
        }
      : undefined
  )
}

async function seedAccountAShare(dir: string): Promise<string> {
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

function registerDesktop(dir: string, account: () => string | null) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: desktop shared hosts only read these members of ConnectorCloud.
  const cloud = {
    signedInAccount: account,
    origin: () => 'https://cloud.example',
    invites: { up: false, listen: () => () => true, releaseShares: () => {} },
    readShares: async () => AWAY,
    call: async () => AWAY
  } as unknown as ConnectorCloud
  const hosts = registerSharedBotHostsHandlers({
    userDataPath: dir,
    cloud: () => cloud,
    isFenced: () => false,
    homes: {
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
  return { hosts, invoke }
}

describe('desktop shared agent account isolation', () => {
  it('hides cached shared agents of a prior account when another account signs in without sign-out and cloud fails', async () => {
    const dir = tempDir()
    const envId = await seedAccountAShare(dir)

    // Process restarts without sign-out; account B is now signed in while Orca Cloud fails (503).
    openAccount(dir, 'account-b', true)
    const { hosts, invoke } = registerDesktop(dir, () => 'account-b')

    expect(await invoke('sharedBotHosts:list')).toEqual({
      hosts: [],
      sharing: true,
      requests: []
    })
    expect(listSharedHostEnvironments()).toEqual([])
    expect(sharedHostKey(envId)).toBeNull()
    expect(hosts.phones.phoneShares().shares).toEqual([])

    await hosts.refresh()
    expect(await invoke('sharedBotHosts:list')).toEqual({
      hosts: [],
      sharing: true,
      requests: []
    })
    expect(
      await invoke('sharedBotHosts:setSidebarOrder', { environmentId: envId, sidebarOrder: 1 })
    ).toBe(false)
    expect(
      await invoke('sharedBotHosts:sendAgain', {
        environmentId: envId,
        clientMessageId: 'msg-1'
      })
    ).toBe(false)

    await hosts.flushed()
    const saved = readFileSync(join(dir, SHARED_BOT_HOSTS_FILENAME), 'utf8')
    expect(saved).not.toContain('share-a1')
  })

  it('keeps cached shared agents for the same signed-in account while cloud fails', async () => {
    const dir = tempDir()
    const envId = await seedAccountAShare(dir)

    openAccount(dir, 'account-a', true)
    const { hosts, invoke } = registerDesktop(dir, () => 'account-a')

    expect(await invoke('sharedBotHosts:list')).toMatchObject({
      hosts: [{ shareId: 'share-a1', environmentId: envId }],
      sharing: true
    })
    expect(listSharedHostEnvironments().map((env) => env.id)).toEqual([envId])

    await hosts.refresh()
    expect(await invoke('sharedBotHosts:list')).toMatchObject({
      hosts: [{ shareId: 'share-a1', environmentId: envId }],
      sharing: true
    })
  })

  it('shows nothing and preserves cached file when no account is signed in', async () => {
    const dir = tempDir()
    await seedAccountAShare(dir)

    openAccount(dir, null)
    const { hosts, invoke } = registerDesktop(dir, () => null)

    expect(await invoke('sharedBotHosts:list')).toEqual({
      hosts: [],
      sharing: false,
      requests: []
    })
    await hosts.flushed()
    const saved = readFileSync(join(dir, SHARED_BOT_HOSTS_FILENAME), 'utf8')
    expect(saved).toContain('share-a1')
  })
})
