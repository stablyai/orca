// The computer that runs an agent shared with its owner's own account hides the share, never deletes it,
// and hides nothing it isn't sure of.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  newSharedBotHostEntry,
  SHARED_BOT_HOSTS_FILENAME,
  SharedBotHostStore
} from './shared-bot-host-store'
import type { MineShare } from './shared-bot-pairing'
import { SwitchedSharedBotHosts } from './switched-shared-bot-hosts'
import { registerSharedBotHostsHandlers } from '../../ipc/shared-bot-hosts'
import {
  keptSharedHostEnvironmentIds,
  listSharedHostEnvironments,
  sharedHostKey
} from '../../../shared/remote-runtime/pairing/shared-host-keys'
import { withTeamSharingOn } from '../team-share/team-sharing-switch.test-fixture'

const sent = vi.fn()
vi.mock('electron', () => ({
  ipcMain: { handle: () => {}, removeHandler: () => {} },
  BrowserWindow: {
    getAllWindows: () => [{ webContents: { isDestroyed: () => false, send: sent } }]
  }
}))

const KEY_A = Buffer.alloc(32, 1).toString('base64')
const KEY_B = Buffer.alloc(32, 2).toString('base64')
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const share: MineShare = {
  shareId: 'share-1',
  botId: 'bot-1',
  botName: 'Ivy',
  ownerName: 'Ada',
  hostOnline: true,
  state: 'needs-accept',
  held: [],
  hostKey: KEY_A
}

function computer(options: { shares: MineShare[] | null; key: string | null; dir?: string }) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), 'own-agent-shares-'))
  dirs.push(dir)
  const cloud = { shares: options.shares }
  const calls: string[] = []
  const invite = { kind: 'invite' as const, email: 'ada@example.com', addedAt: 0 }
  const own = {
    bots: [{ id: 'bot-1', shares: [{ ...invite, shareId: 'share-1' }] }],
    hostKey: options.key
  }
  const service = new SwitchedSharedBotHosts(
    {
      userDataPath: dir,
      account: () => 'ada',
      cloud: () => ({
        mine: async () => {
          calls.push('mine')
          return cloud.shares
            ? { ok: true, value: { v: 1, shares: cloud.shares } }
            : { ok: false, status: null, error: null, retryAfterMs: null }
        },
        accept: async (shareId) => {
          calls.push(`accept ${shareId}`)
          return { ok: true, value: { status: 'queued' } }
        },
        decline: async (shareId) => {
          calls.push(`decline ${shareId}`)
          return { ok: true, value: { status: 'declined' } }
        },
        hold: async () => ({ ok: true, value: { status: 'held' } })
      }),
      publish: () => {}
    },
    () => true,
    () => own
  )
  return { service, cloud, calls, own }
}

/** A profile that kept a copy of the agent, with the host's offer, before. Its file's bytes. */
async function keptCopy() {
  const dir = mkdtempSync(join(tmpdir(), 'own-agent-kept-'))
  const store = new SharedBotHostStore(dir)
  store.put({
    ...newSharedBotHostEntry(share),
    hostKey: KEY_A,
    offer: {
      v: 1,
      relay: {
        v: 1,
        directorUrl: 'https://director.example',
        cellUrl: 'https://cell.example',
        assignmentEpoch: 1,
        relayHostId: 'AbCdEf0123_-xyZ9',
        inviteToken: 'i'.repeat(43),
        e2eeFraming: 2,
        inviteExpiresAt: 0
      },
      hostPublicKeyB64: KEY_A,
      deviceId: 'device-1',
      botId: 'bot-1'
    }
  })
  await store.flushed()
  return { dir, bytes: () => readFileSync(join(dir, SHARED_BOT_HOSTS_FILENAME), 'utf8') }
}

const shown = (service: SwitchedSharedBotHosts) => ({
  hosts: service.views().map((view) => view.shareId),
  requests: service.state().requests?.map((request) => request.shareId),
  phone: service.phones.phoneShares().shares.map((entry) => entry.shareId),
  phoneRequests: service.phones.phoneShares().requests?.map((request) => request.shareId)
})
const NOTHING = { hosts: [], requests: [], phone: [], phoneRequests: [] }

describe('an agent its owner shared with their own account', () => {
  it.each([
    ['runs here', {}, []],
    ['is a share this computer never made', { shareId: 'share-2' }, ['share-2']],
    ['is another agent', { botId: 'bot-2' }, ['share-1']],
    ['runs on another computer', { hostKey: KEY_B }, ['share-1']],
    ['names no key', { hostKey: undefined }, ['share-1']]
  ])('waiting for Accept, when it %s', async (_when, listed, requests) => {
    const { service } = computer({ shares: [{ ...share, ...listed }], key: KEY_A })
    await service.refresh()
    service.stop()
    expect(shown(service)).toEqual({ ...NOTHING, requests, phoneRequests: requests })
  })

  it('is hidden with its entry and keys kept byte for byte, and shows once it runs elsewhere', async () => {
    const { dir, bytes } = await keptCopy()
    const before = bytes()
    const { service, cloud, calls } = computer({ dir, shares: null, key: KEY_A })
    await service.refresh()
    expect(shown(service)).toEqual(NOTHING)
    cloud.shares = [{ ...share, state: 'ready' }]
    await service.refresh()
    await service.flushed()
    expect(shown(service)).toEqual(NOTHING)
    expect(bytes()).toBe(before)
    // Neither accepted, dialed nor declined.
    expect(calls).toEqual(['mine', 'mine'])
    const { deviceKey } = service.store.get('share-1')!

    cloud.shares = [{ ...share, state: 'ready', hostKey: KEY_B }]
    await service.refresh()
    service.stop()
    expect(shown(service)).toEqual({ ...NOTHING, hosts: ['share-1'], phone: ['share-1'] })
    expect(calls).toContain('accept share-1')
    expect(service.store.get('share-1')?.deviceKey).toEqual(deviceKey)
  })

  it('shows until this computer knows its own key', async () => {
    const { dir } = await keptCopy()
    const { service, own } = computer({ dir, shares: null, key: null })
    await service.ready()
    expect(shown(service).hosts).toEqual(['share-1'])
    own.hostKey = KEY_A
    expect(shown(service)).toEqual(NOTHING)
    service.stop()
  })

  describe('in the app', () => {
    withTeamSharingOn()

    it('is published again without it once the key is known, with no read, its host still kept', async () => {
      const { dir } = await keptCopy()
      const { own } = computer({ dir, shares: null, key: null })
      let keyReady = () => {}
      const hosts = registerSharedBotHostsHandlers({
        userDataPath: dir,
        cloud: () => null,
        isFenced: () => true,
        homes: { folderWorkspaceIds: () => [], deleteFolderWorkspace: async () => {} },
        phoneSharesChanged: () => {},
        ownAgents: () => own,
        onOwnKeyReady: (listener) => (keyReady = listener)
      })
      await hosts.ready()
      const { environmentId } = hosts.store.get('share-1')!
      expect(listSharedHostEnvironments().map(({ id }) => id)).toEqual([environmentId])
      const read = vi.spyOn(hosts, 'refresh')
      own.hostKey = KEY_A
      keyReady()
      await vi.waitFor(() =>
        expect(sent).toHaveBeenLastCalledWith(
          'sharedBotHosts:changed',
          expect.objectContaining({ hosts: [], requests: [] })
        )
      )
      expect(read).not.toHaveBeenCalled()
      expect(listSharedHostEnvironments().map(({ id }) => id)).toEqual([])
      expect(sharedHostKey(environmentId)).toBeNull()
      expect(await keptSharedHostEnvironmentIds()).toEqual(new Set([environmentId]))
      hosts.stop()
    })
  })
})
