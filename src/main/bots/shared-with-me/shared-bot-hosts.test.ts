import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, describe, expect, it } from 'vitest'
import { SharedBotHosts } from './shared-bot-hosts'
import { UNREADABLE_ANSWER } from '../../connector-cloud/connector-cloud-request'
import { SharedBotHeldSends } from './shared-bot-held-sends'
import { SHARED_BOT_HOSTS_FILENAME, SharedBotHostStore } from './shared-bot-host-store'
import { removeOldSharedBotHomes } from './shared-bot-home-cleanup'
import { SHARED_HOSTS_HOLD_WHILE_AWAY } from '../../../shared/bots/shared-with-me/shared-bot-hosts'
import { structuredAgentSessionMessageSendMutation } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { SharedBotHostEntry } from './shared-bot-host-store'
import { ACCEPT_RETRY_MS, nextPairingStep, sendsHeld, type MineShare } from './shared-bot-pairing'
import { withoutRefusedCredential } from '../../../shared/remote-runtime/relay/client/shared-host-relay-link'
import type { SharedBotsCloud } from './shared-bots-cloud'
import type {
  ConnectorShareAcceptRequest,
  ConnectorShareHoldRequest
} from '../../../shared/connector-share-contract'

// Held sends are off while SHARED_HOSTS_HOLD_WHILE_AWAY is: their tests run again when it is on.
const heldIt = it.skipIf(!SHARED_HOSTS_HOLD_WHILE_AWAY)

const HOST = nacl.box.keyPair()
const HOST_KEY = Buffer.from(HOST.publicKey).toString('base64')
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function share(overrides: Partial<MineShare> = {}): MineShare {
  return {
    shareId: 'share-1',
    botId: 'bot-1',
    botName: 'Ivy',
    ownerName: 'Jinwoo Hong',
    hostOnline: true,
    // Accepted by this account (as a share from before Accept existed): it pairs without asking.
    state: 'ready',
    held: [],
    ...overrides
  }
}

function entry(overrides: Partial<SharedBotHostEntry> = {}): SharedBotHostEntry {
  return {
    shareId: 'share-1',
    environmentId: 'env-1',
    botId: 'bot-1',
    botName: 'Ivy',
    ownerName: 'Jinwoo Hong',
    deviceKey: { publicKeyB64: 'd', secretKeyB64: 'd' },
    sealKey: { publicKeyB64: 's', secretKeyB64: 's' },
    held: [],
    phones: [],
    ...overrides
  }
}

const offer = (inviteExpiresAt: number): NonNullable<SharedBotHostEntry['offer']> => ({
  v: 1,
  relay: {
    v: 1,
    directorUrl: 'https://director.example',
    cellUrl: 'https://cell.example',
    assignmentEpoch: 1,
    relayHostId: 'AbCdEf0123_-xyZ9',
    inviteToken: 'i'.repeat(43),
    e2eeFraming: 2,
    inviteExpiresAt
  },
  hostPublicKeyB64: HOST_KEY,
  deviceId: 'device-1',
  botId: 'bot-1'
})

function hosts(
  mine: () => MineShare[] | Promise<MineShare[]>,
  now: () => number,
  hold: SharedBotsCloud['hold'] = async () => ({ ok: true, value: { status: 'held' } }),
  phoneSharesChanged?: () => void
) {
  const holds: [string, ConnectorShareHoldRequest][] = []
  const dir = mkdtempSync(join(tmpdir(), 'shared-bot-hosts-'))
  dirs.push(dir)
  const accepts: [string, ConnectorShareAcceptRequest][] = []
  const declines: string[] = []
  let mineReads = 0
  // As the cloud does, a read lists every message it has taken, waiting unless `mine` says more.
  const taken: [string, string][] = []
  const cloud: SharedBotsCloud = {
    mine: async () => {
      mineReads += 1
      const shares = (await mine()).map((listed) => ({
        ...listed,
        held: [
          ...listed.held,
          ...taken
            .filter(
              ([shareId, id]) =>
                shareId === listed.shareId &&
                !listed.held.some((message) => message.clientMessageId === id)
            )
            .map(([, clientMessageId]) => ({ clientMessageId, state: 'waiting' as const }))
        ]
      }))
      return { ok: true, value: { v: 1, shares } }
    },
    accept: async (shareId, request) => {
      accepts.push([shareId, request])
      return { ok: true, value: { status: 'queued' } }
    },
    decline: async (shareId) => {
      declines.push(shareId)
      return { ok: true, value: { status: 'declined' } }
    },
    hold: async (shareId, request) => {
      holds.push([shareId, request])
      const answer = await hold(shareId, request)
      if (answer.ok) {
        taken.push([shareId, request.clientMessageId])
      }
      return answer
    }
  }
  const published: string[][] = []
  const service = new SharedBotHosts({
    userDataPath: dir,
    account: () => 'ada',
    cloud: () => cloud,
    // As the desktop's publish does (ipc/shared-bot-hosts.ts).
    publish: (state) => {
      published.push(state.hosts.map((view) => view.shareId))
      service.phones.noteListed(phoneSharesChanged)
    },
    now
  })
  return { service, accepts, declines, holds, published, mineReads: () => mineReads, dir }
}

describe('shared agent pairing', () => {
  it('accepts again with the same device keys once the invite expired and the host is back', async () => {
    let now = 1_000
    let online = true
    const { service, accepts } = hosts(
      () => [share({ hostOnline: online })],
      () => now
    )
    await service.refresh()
    online = false
    now += ACCEPT_RETRY_MS + 1
    await service.refresh()
    expect(accepts).toHaveLength(1)
    online = true
    await service.refresh()
    service.stop()
    expect(accepts).toHaveLength(2)
    const [first, second] = accepts
    expect(second).toEqual(first)
  })

  it('never dials an invite that is past its expiry or that the relay refused', () => {
    const live = entry({ offer: offer(10), acceptedAt: 0 })
    expect(nextPairingStep(live, share(), 5).kind).toBe('connect')
    expect(nextPairingStep(live, share(), 10 + ACCEPT_RETRY_MS)).toEqual({ kind: 'accept' })
    const refused = withoutRefusedCredential(live, { kind: 'invite', inviteToken: 'i'.repeat(43) })
    expect(nextPairingStep(refused, share({ hostOnline: false }), 5)).toEqual({ kind: 'wait' })
    expect(refused.offer?.deviceId).toBe('device-1')
  })
})

const sendParams = (sessionId: string, clientOperationId: string) =>
  structuredAgentSessionMessageSendMutation({
    sessionId,
    clientOperationId,
    expectedRuntimeFence: null,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] }
  })

describe('a held message and a cloud read that cross', () => {
  heldIt(
    'keeps a message held while a read was out until a read lists it, then drops it once one doesn’t',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shared-bot-cross-'))
      dirs.push(dir)
      const store = new SharedBotHostStore(dir)
      await store.load()
      const device = nacl.sign.keyPair()
      store.put(
        entry({
          hostKey: HOST_KEY,
          deviceKey: {
            publicKeyB64: Buffer.from(device.publicKey).toString('base64'),
            secretKeyB64: Buffer.from(device.secretKey).toString('base64')
          }
        })
      )
      let accept: () => void = () => {}
      const held = new SharedBotHeldSends({
        store,
        cloud: () => ({
          mine: async () => UNREADABLE_ANSWER,
          accept: async () => UNREADABLE_ANSWER,
          decline: async () => ({ ok: true, value: { status: 'declined' } }),
          hold: () =>
            new Promise((resolve) => {
              accept = () => resolve({ ok: true, value: { status: 'held' } })
            })
        }),
        now: () => 5,
        changed: () => {}
      })
      // A cloud read: begun at one point, its answer applied later.
      const begin = () => {
        const read = held.beginRead()
        return (listed: MineShare['held']): void => {
          held.applyMine([share({ hostKey: HOST_KEY, held: listed })], read)
          const current = store.get('share-1')!
          store.put({ ...current, held: held.settle(current.held, read) })
        }
      }
      const sending = held.send(store.get('share-1')!, 'offline', sendParams('chat-0001', 'm1'))
      await new Promise((resolve) => setTimeout(resolve, 0))
      // Out while m1 was being held: its answer can't list it yet.
      const crossing = begin()
      accept()
      await sending
      crossing([])
      const ids = () => store.get('share-1')!.held.map((message) => message.clientMessageId)
      expect(ids()).toEqual(['m1'])
      begin()([{ clientMessageId: 'm1', state: 'waiting' }])
      expect(ids()).toEqual(['m1'])
      begin()([])
      expect(ids()).toEqual([])
    }
  )

  it('settles a message kept from an earlier run that the cloud no longer lists, so its chat goes live', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shared-bot-aged-'))
    dirs.push(dir)
    // Held, then Orca quit before any read listed it; the cloud aged it out meanwhile.
    const kept = entry({
      hostKey: HOST_KEY,
      held: [{ clientMessageId: 'm1', chat: { sessionId: 'chat-0001' }, text: 'Hi', sentAt: 0 }]
    })
    writeFileSync(join(dir, SHARED_BOT_HOSTS_FILENAME), JSON.stringify({ v: 1, shares: [kept] }))
    const service = new SharedBotHosts({
      userDataPath: dir,
      account: () => 'ada',
      cloud: () => ({
        mine: async () => ({ ok: true, value: { v: 1, shares: [share({ hostKey: HOST_KEY })] } }),
        accept: async () => ({ ok: true, value: { status: 'queued' } }),
        decline: async () => ({ ok: true, value: { status: 'declined' } }),
        hold: async () => ({ ok: true, value: { status: 'held' } })
      }),
      publish: () => {},
      now: () => 0
    })
    await service.refresh()
    service.stop()
    await service.flushed()
    const store = new SharedBotHostStore(dir)
    await store.load()
    const settled = store.get('share-1')!
    expect(settled.held).toEqual([])
    expect(sendsHeld(settled, 'live', { sessionId: 'chat-0001' }, new Map())).toBe(false)
  })
})

describe('the homes an older build kept for shared agents', () => {
  it('keeps a home whose delete failed, to try again at the next start', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shared-bot-home-retry-'))
    dirs.push(dir)
    const store = new SharedBotHostStore(dir)
    await store.load()
    store.put(entry({ homeWorkspaceId: 'old-home' }))
    await removeOldSharedBotHomes({
      userDataPath: dir,
      store,
      folderWorkspaceIds: () => ['old-home'],
      deleteFolderWorkspace: () => Promise.reject(new Error('busy'))
    })
    expect(store.get('share-1')?.homeWorkspaceId).toBe('old-home')
  })

  it('never writes back a share that ended or changed while its old home was deleted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shared-bot-home-race-'))
    dirs.push(dir)
    const store = new SharedBotHostStore(dir)
    await store.load()
    store.put(entry({ homeWorkspaceId: 'home-1' }))
    store.put(entry({ shareId: 'share-2', environmentId: 'env-2', homeWorkspaceId: 'home-2' }))
    await removeOldSharedBotHomes({
      userDataPath: dir,
      store,
      folderWorkspaceIds: () => ['home-1', 'home-2'],
      // The cloud's list lands meanwhile: share-1 ended, share-2's name changed.
      deleteFolderWorkspace: async (id) => {
        if (id === 'home-1') {
          store.remove(new Set(['share-1']))
        } else {
          store.put({ ...store.get('share-2')!, botName: 'Renamed' })
        }
      }
    })
    expect(store.get('share-1')).toBeUndefined()
    expect(store.get('share-2')).toMatchObject({ botName: 'Renamed' })
    expect(store.get('share-2')?.homeWorkspaceId).toBeUndefined()
  })
})
