import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sealBotTeamShareOffer } from '../../../shared/bots/bot-team-share-seal'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '../../../shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import * as secureWrite from '../../../shared/secure-storage/secure-file-async-write'
import {
  newSharedBotHostEntry,
  SHARED_BOT_HOSTS_FILENAME,
  SharedBotHostStore,
  type SharedBotHostEntry
} from './shared-bot-host-store'
import { applySharedBotMine } from './shared-bot-mine-apply'
import type { MineShare } from './shared-bot-pairing'

describe('applying a share-list refresh to the recipient store', () => {
  const dirs: string[] = []
  afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'shared-bot-mine-apply-'))
    dirs.push(dir)
    return dir
  }

  function readDisk(dir: string): {
    v: number
    shares: Record<string, unknown>[]
    declined: unknown[]
  } {
    return JSON.parse(readFileSync(join(dir, SHARED_BOT_HOSTS_FILENAME), 'utf8'))
  }

  function makeShare(
    shareId: string,
    botName: string,
    ownerName: string,
    extra: Partial<MineShare> = {}
  ): MineShare {
    return {
      shareId,
      botId: `agent-${shareId}`,
      botName,
      ownerName,
      hostOnline: true,
      state: 'ready',
      held: [],
      ...extra
    }
  }

  function makeOfferFor(entry: SharedBotHostEntry) {
    const hostPublicKeyB64 = Buffer.from(
      NODE_PAIRED_E2EE_PRIMITIVES.generateKeyPair().publicKey
    ).toString('base64')
    const offer = {
      v: 1 as const,
      relay: {
        v: 1 as const,
        directorUrl: 'https://director.example.com',
        cellUrl: 'https://cell.example.com',
        assignmentEpoch: 1,
        relayHostId: 'AAAAAAAAAAAAAAAA',
        inviteToken: 'A'.repeat(43),
        e2eeFraming: 2 as const,
        inviteExpiresAt: 10_000
      },
      hostPublicKeyB64,
      deviceId: 'device-1',
      botId: entry.botId
    }
    const sealedOffer = sealBotTeamShareOffer(NODE_PAIRED_E2EE_PRIMITIVES, {
      sealKey: entry.sealKey.publicKeyB64,
      offer
    })
    return { offer, sealedOffer }
  }

  const keepAllHeld = {
    applyMine: () => {},
    settle: (held: SharedBotHostEntry['held']) => [...held]
  }

  it('does zero store writes when a refresh has N unchanged shares', async () => {
    const dir = tempDir()
    const shares: MineShare[] = [
      makeShare('share-1', 'Kestrel', 'Maren', { hostKey: 'host-key-1' }),
      makeShare('share-2', 'Lantern', 'Devon'),
      makeShare('share-3', 'Compass', 'Priya'),
      makeShare('share-4', 'Beacon', 'Toby')
    ]
    const entries = shares.map((share) => newSharedBotHostEntry(share))
    const { offer, sealedOffer } = makeOfferFor(entries[1]!)
    entries[0] = { ...entries[0]!, hostKey: 'host-key-1' }
    entries[1] = { ...entries[1]!, offer, hostKey: offer.hostPublicKeyB64 }
    entries[2] = {
      ...entries[2]!,
      held: [
        {
          clientMessageId: 'msg-1',
          chat: { sessionId: 'chat-1' },
          text: 'Checking in',
          sentAt: 100
        }
      ]
    }
    shares[1] = {
      ...shares[1]!,
      offers: [
        {
          devicePublicKey: entries[1]!.deviceKey.publicKeyB64,
          sealedOffer
        }
      ]
    }

    writeFileSync(
      join(dir, SHARED_BOT_HOSTS_FILENAME),
      JSON.stringify({ v: 1, shares: entries, declined: [] })
    )
    const store = new SharedBotHostStore(dir)
    await store.load()

    const writeSpy = vi.spyOn(secureWrite, 'writeSecureFileAsync')
    const gone = applySharedBotMine({ store, held: keepAllHeld, closeLink: () => {} }, shares, 1)
    await store.flushed()

    expect(gone).toEqual([])
    expect(writeSpy).toHaveBeenCalledTimes(0)
  })

  it('does exactly one store write containing the change when 1 of N shares changed', async () => {
    const dir = tempDir()
    const initial: MineShare[] = [
      makeShare('share-1', 'Kestrel', 'Maren'),
      makeShare('share-2', 'Lantern', 'Devon'),
      makeShare('share-3', 'Compass', 'Priya'),
      makeShare('share-4', 'Beacon', 'Toby')
    ]
    const entries = initial.map((share) => newSharedBotHostEntry(share))
    writeFileSync(
      join(dir, SHARED_BOT_HOSTS_FILENAME),
      JSON.stringify({ v: 1, shares: entries, declined: [] })
    )

    const store = new SharedBotHostStore(dir)
    await store.load()

    const writeSpy = vi.spyOn(secureWrite, 'writeSecureFileAsync')
    const refreshed = initial.map((share) =>
      share.shareId === 'share-3' ? { ...share, botName: 'Astrolabe' } : share
    )
    applySharedBotMine({ store, held: keepAllHeld, closeLink: () => {} }, refreshed, 1)
    await store.flushed()

    expect(writeSpy).toHaveBeenCalledTimes(1)
    expect(store.get('share-3')?.botName).toBe('Astrolabe')

    const reloaded = new SharedBotHostStore(dir)
    await reloaded.load()
    expect(reloaded.get('share-3')?.botName).toBe('Astrolabe')
    expect(
      reloaded
        .list()
        .map((entry) => entry.shareId)
        .sort()
    ).toEqual(['share-1', 'share-2', 'share-3', 'share-4'])
  })

  it('removes revoked shares in a single store write and preserves closeLink and removal semantics', async () => {
    const dir = tempDir()
    const initial: MineShare[] = [
      makeShare('share-1', 'Kestrel', 'Maren'),
      makeShare('share-2', 'Lantern', 'Devon'),
      makeShare('share-3', 'Compass', 'Priya'),
      makeShare('share-4', 'Beacon', 'Toby')
    ]
    const entries = initial.map((share) => newSharedBotHostEntry(share))
    const unreadableRevoked = {
      shareId: 'share-future-revoked',
      futureShape: true,
      deviceKey: { publicKeyB64: 'pk-future', secretKeyB64: 'sk-future' },
      sealKey: { publicKeyB64: 'spk-future', secretKeyB64: 'ssk-future' }
    }
    writeFileSync(
      join(dir, SHARED_BOT_HOSTS_FILENAME),
      JSON.stringify({ v: 1, shares: [...entries, unreadableRevoked], declined: [] })
    )

    const store = new SharedBotHostStore(dir)
    await store.load()
    const revokedEnvId = store.get('share-2')!.environmentId

    const closedDuringLookup: { shareId: string; hadEntry: boolean }[] = []
    let removedNotifications = 0
    store.onRemoved(() => {
      removedNotifications += 1
    })

    const writeSpy = vi.spyOn(secureWrite, 'writeSecureFileAsync')
    const refreshed = initial
      .filter((share) => share.shareId !== 'share-2')
      .map((share) => (share.shareId === 'share-4' ? { ...share, ownerName: 'Nora' } : share))

    const gone = applySharedBotMine(
      {
        store,
        held: keepAllHeld,
        closeLink: (shareId) => {
          closedDuringLookup.push({ shareId, hadEntry: store.get(shareId) !== undefined })
        }
      },
      refreshed,
      1
    )
    await store.flushed()

    expect(writeSpy).toHaveBeenCalledTimes(1)
    expect(gone.map((entry) => entry.shareId)).toEqual(['share-2'])
    expect(closedDuringLookup).toEqual([{ shareId: 'share-2', hadEntry: true }])
    expect(removedNotifications).toBe(1)
    expect(store.wasRemoved(revokedEnvId)).toBe(true)
    expect(store.get('share-2')).toBeUndefined()
    expect(store.get('share-4')?.ownerName).toBe('Nora')

    const onDisk = readDisk(dir)
    expect(onDisk.shares.map((entry) => entry.shareId).sort()).toEqual([
      'share-1',
      'share-3',
      'share-4'
    ])
  })

  it('keeps entry order identical to the cloud list when a middle share changes', async () => {
    const dir = tempDir()
    const initial: MineShare[] = [
      makeShare('share-1', 'Kestrel', 'Maren'),
      makeShare('share-2', 'Lantern', 'Devon'),
      makeShare('share-3', 'Compass', 'Priya'),
      makeShare('share-4', 'Beacon', 'Toby')
    ]
    const entries = initial.map((share) => newSharedBotHostEntry(share))
    writeFileSync(
      join(dir, SHARED_BOT_HOSTS_FILENAME),
      JSON.stringify({ v: 1, shares: entries, declined: [] })
    )

    const store = new SharedBotHostStore(dir)
    await store.load()

    const writeSpy = vi.spyOn(secureWrite, 'writeSecureFileAsync')
    const refreshed = initial.map((share) =>
      share.shareId === 'share-2' ? { ...share, botName: 'Sundial' } : share
    )
    applySharedBotMine({ store, held: keepAllHeld, closeLink: () => {} }, refreshed, 1)
    await store.flushed()

    expect(writeSpy).toHaveBeenCalledTimes(1)
    expect(store.list().map((entry) => entry.shareId)).toEqual([
      'share-1',
      'share-2',
      'share-3',
      'share-4'
    ])
    expect(readDisk(dir).shares.map((entry) => entry.shareId)).toEqual([
      'share-1',
      'share-2',
      'share-3',
      'share-4'
    ])
  })

  it('preserves a put between two refreshes without losing it or reordering the store', async () => {
    const dir = tempDir()
    const shares: MineShare[] = [
      makeShare('share-1', 'Kestrel', 'Maren'),
      makeShare('share-2', 'Lantern', 'Devon'),
      makeShare('share-3', 'Compass', 'Priya')
    ]
    const entries = shares.map((share) => newSharedBotHostEntry(share))
    writeFileSync(
      join(dir, SHARED_BOT_HOSTS_FILENAME),
      JSON.stringify({ v: 1, shares: entries, declined: [] })
    )

    const store = new SharedBotHostStore(dir)
    await store.load()

    const writeSpy = vi.spyOn(secureWrite, 'writeSecureFileAsync')
    applySharedBotMine({ store, held: keepAllHeld, closeLink: () => {} }, shares, 1)
    store.put({ ...store.get('share-1')!, acceptedAt: 500 })
    applySharedBotMine({ store, held: keepAllHeld, closeLink: () => {} }, shares, 2)
    await store.flushed()

    expect(writeSpy).toHaveBeenCalledTimes(1)
    expect(store.get('share-1')?.acceptedAt).toBe(500)
    expect(store.list().map((entry) => entry.shareId)).toEqual(['share-1', 'share-2', 'share-3'])

    const reloaded = new SharedBotHostStore(dir)
    await reloaded.load()
    expect(reloaded.get('share-1')?.acceptedAt).toBe(500)
    expect(reloaded.list().map((entry) => entry.shareId)).toEqual(['share-1', 'share-2', 'share-3'])
  })

  it('retries a transiently failed write on the next unchanged refresh, then stops writing once saved', async () => {
    const dir = tempDir()
    const initial: MineShare[] = [
      makeShare('share-1', 'Kestrel', 'Maren'),
      makeShare('share-2', 'Lantern', 'Devon'),
      makeShare('share-3', 'Compass', 'Priya')
    ]
    const entries = initial.map((share) => newSharedBotHostEntry(share))
    writeFileSync(
      join(dir, SHARED_BOT_HOSTS_FILENAME),
      JSON.stringify({ v: 1, shares: entries, declined: [] })
    )

    const store = new SharedBotHostStore(dir)
    await store.load()

    const writeSpy = vi
      .spyOn(secureWrite, 'writeSecureFileAsync')
      .mockRejectedValueOnce(new Error('transient write failure'))
    const refreshed = initial.map((share) =>
      share.shareId === 'share-2' ? { ...share, botName: 'Sundial' } : share
    )

    applySharedBotMine({ store, held: keepAllHeld, closeLink: () => {} }, refreshed, 1)
    await store.flushed()
    expect(writeSpy).toHaveBeenCalledTimes(1)

    applySharedBotMine({ store, held: keepAllHeld, closeLink: () => {} }, refreshed, 2)
    await store.flushed()
    expect(writeSpy).toHaveBeenCalledTimes(2)

    const reloaded = new SharedBotHostStore(dir)
    await reloaded.load()
    expect(reloaded.get('share-2')?.botName).toBe('Sundial')

    applySharedBotMine({ store, held: keepAllHeld, closeLink: () => {} }, refreshed, 3)
    await store.flushed()
    expect(writeSpy).toHaveBeenCalledTimes(2)
  })

  it('writes once on a cloud-only reorder and zero times on the next identical refresh', async () => {
    const dir = tempDir()
    const initial: MineShare[] = [
      makeShare('share-1', 'Kestrel', 'Maren'),
      makeShare('share-2', 'Lantern', 'Devon'),
      makeShare('share-3', 'Compass', 'Priya')
    ]
    const entries = initial.map((share) => newSharedBotHostEntry(share))
    writeFileSync(
      join(dir, SHARED_BOT_HOSTS_FILENAME),
      JSON.stringify({ v: 1, shares: entries, declined: [] })
    )

    const store = new SharedBotHostStore(dir)
    await store.load()

    const writeSpy = vi.spyOn(secureWrite, 'writeSecureFileAsync')
    const reordered = [initial[2]!, initial[0]!, initial[1]!]

    applySharedBotMine({ store, held: keepAllHeld, closeLink: () => {} }, reordered, 1)
    await store.flushed()

    expect(writeSpy).toHaveBeenCalledTimes(1)
    expect(store.list().map((entry) => entry.shareId)).toEqual(['share-3', 'share-1', 'share-2'])
    expect(readDisk(dir).shares.map((entry) => entry.shareId)).toEqual([
      'share-3',
      'share-1',
      'share-2'
    ])

    applySharedBotMine({ store, held: keepAllHeld, closeLink: () => {} }, reordered, 2)
    await store.flushed()

    expect(writeSpy).toHaveBeenCalledTimes(1)
  })
})
