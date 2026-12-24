import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  newSharedBotHostEntry,
  SHARED_BOT_HOSTS_FILENAME,
  SharedBotHostStore
} from './shared-bot-host-store'
import { applySharedBotMine, sharedBotRequests } from './shared-bot-mine-apply'
import type { MineShare } from './shared-bot-pairing'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '../../../shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'

describe('the shared agents file a newer Orca wrote', () => {
  const dirs: string[] = []
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

  function fileIn(contents: unknown): string {
    const dir = mkdtempSync(join(tmpdir(), 'shared-bot-hosts-newer-'))
    dirs.push(dir)
    writeFileSync(join(dir, SHARED_BOT_HOSTS_FILENAME), JSON.stringify(contents))
    return dir
  }

  it('persists the latest renewals together without restoring removed shares', async () => {
    const dir = fileIn({ v: 1, shares: [] })
    const store = new SharedBotHostStore(dir)
    await store.load()
    let serialized = 0
    const shares = ['share-1', 'share-2', 'share-3'].map((shareId) => ({
      ...newSharedBotHostEntry({ shareId, botId: shareId, botName: 'Bot', ownerName: 'Owner' }),
      resume: {
        token: 't',
        hash: 'h',
        version: 1,
        relay: { cellUrl: 'wss://cell', relayHostId: 'r' }
      },
      held: [
        {
          clientMessageId: 'm',
          chat: { sessionId: 'chat' },
          sentAt: 1,
          text: '',
          attachments: [
            {
              name: 'a',
              get contentBase64() {
                serialized++
                return 'YQ=='
              }
            }
          ]
        }
      ]
    }))
    store.update({ put: shares })
    await store.flushed()
    serialized = 0
    store.noteRenewed('share-1', 10)
    store.noteRenewed('share-2', 11)
    store.noteRenewed('share-1', 12)
    expect(store.get('share-1')?.resume?.renewedAt).toBe(12)
    await store.flushed()
    expect(serialized).toBe(3)
    const flushed = new SharedBotHostStore(dir)
    await flushed.load()
    expect(flushed.get('share-1')?.resume?.renewedAt).toBe(12)
    expect(flushed.get('share-2')?.resume?.renewedAt).toBe(11)

    serialized = 0
    store.noteRenewed('share-1', 13)
    store.remove(new Set(['share-3']))
    store.noteRenewed('share-3', 14)
    await store.flushed()
    expect(serialized).toBe(2)
    const reopened = new SharedBotHostStore(dir)
    await reopened.load()
    expect(reopened.list().map((entry) => entry.resume?.renewedAt)).toEqual([13, 11])
    expect(reopened.get('share-1')?.held[0]?.attachments?.[0]?.contentBase64).toBe('YQ==')
  })

  const read = (dir: string): unknown =>
    JSON.parse(readFileSync(join(dir, SHARED_BOT_HOSTS_FILENAME), 'utf8'))

  it('keeps fields and entries this build cannot read, and every key, through a save', async () => {
    const known = newSharedBotHostEntry({
      shareId: 'share-1',
      botId: 'bot-1',
      botName: 'Ranger',
      ownerName: 'Jin'
    })
    const newer = {
      ...known,
      futureField: { kept: true },
      deviceKey: { ...known.deviceKey, futureKeyField: 1 },
      resume: {
        token: 't',
        hash: 'h',
        version: 1,
        relay: { cellUrl: 'wss://cell', relayHostId: 'r', futureRelayField: 'x' },
        futureResumeField: 2
      },
      held: [
        {
          clientMessageId: 'm1',
          chat: { sessionId: 'chat-1', futureChatField: 'c' },
          text: 'Hi',
          sentAt: 0,
          futureHeldField: 3
        }
      ],
      phones: [{ phoneDeviceId: 'p1', hostDeviceId: 'h1', futurePhoneField: 4 }]
    }
    // A share this build can't read at all: its keys are still another build's to use.
    const unreadable = {
      shareId: 'share-2',
      futureShape: true,
      deviceKey: { publicKeyB64: 'pk2', secretKeyB64: 'sk2' },
      sealKey: { publicKeyB64: 'spk2', secretKeyB64: 'ssk2' }
    }
    const declinedLater = { shareId: 'share-9', declinedAt: 'a newer kind of time' }
    const dir = fileIn({
      v: 1,
      futureTopLevel: ['kept'],
      shares: [newer, unreadable],
      declined: [{ shareId: 'share-8', declinedAt: 5 }, declinedLater]
    })

    const store = new SharedBotHostStore(dir)
    await store.load()
    expect(store.readEveryShare()).toBe(false)
    store.put({ ...store.get('share-1')!, botName: 'Renamed' })
    store.decline('share-3', 7)
    await store.flushed()

    expect(read(dir)).toEqual({
      v: 1,
      futureTopLevel: ['kept'],
      shares: [{ ...newer, botName: 'Renamed' }, unreadable],
      declined: [
        { shareId: 'share-8', declinedAt: 5 },
        { shareId: 'share-3', declinedAt: 7 },
        declinedLater
      ]
    })
  })

  it("keeps the offer's relay fields and declined rows it can't read, past any count", async () => {
    const known = newSharedBotHostEntry({
      shareId: 'share-1',
      botId: 'bot-1',
      botName: 'Ranger',
      ownerName: 'Jin'
    })
    const offer = {
      v: 1,
      relay: {
        v: 1,
        directorUrl: 'https://director.example.com',
        cellUrl: 'https://cell.example.com',
        assignmentEpoch: 1,
        relayHostId: 'AAAAAAAAAAAAAAAA',
        inviteToken: 'A'.repeat(43),
        e2eeFraming: 2,
        inviteExpiresAt: 2,
        futureRelayField: 'kept'
      },
      hostPublicKeyB64: Buffer.from(
        NODE_PAIRED_E2EE_PRIMITIVES.generateKeyPair().publicKey
      ).toString('base64'),
      deviceId: 'device-1',
      botId: 'bot-1'
    }
    const declined = Array.from({ length: 1200 }, (_, index) => ({
      shareId: `declined-${index}`,
      declinedAt: index,
      futureDeclinedField: index
    }))
    const dir = fileIn({ v: 1, shares: [{ ...known, offer }], declined })

    const store = new SharedBotHostStore(dir)
    await store.load()
    store.put({ ...store.get('share-1')!, botName: 'Renamed' })
    await store.flushed()

    expect(read(dir)).toEqual({
      v: 1,
      shares: [{ ...known, offer, botName: 'Renamed' }],
      declined
    })
  })

  it('never keeps a second entry, with new keys, for a share it can only keep as it was', async () => {
    const unreadable = {
      shareId: 'share-2',
      futureShape: true,
      deviceKey: { publicKeyB64: 'pk2', secretKeyB64: 'sk2' },
      sealKey: { publicKeyB64: 'spk2', secretKeyB64: 'ssk2' }
    }
    const dir = fileIn({ v: 1, shares: [unreadable], declined: [] })
    const store = new SharedBotHostStore(dir)
    await store.load()
    const listed: MineShare = {
      shareId: 'share-2',
      botId: 'bot-2',
      botName: 'Scout',
      ownerName: 'Jin',
      hostOnline: true,
      state: 'ready',
      held: []
    }

    applySharedBotMine(
      { store, held: { applyMine: () => {}, settle: (held) => [...held] }, closeLink: () => {} },
      [listed],
      0
    )
    store.put(newSharedBotHostEntry(listed))
    await store.flushed()

    expect(read(dir)).toEqual({ v: 1, shares: [unreadable], declined: [] })
    expect(
      sharedBotRequests(
        store,
        new Map([['share-2', { ...listed, state: 'needs-accept' as const }]])
      )
    ).toEqual([])
  })

  it('never writes over a file whose shape this build does not know', async () => {
    const contents = { v: 2, everything: 'else' }
    const dir = fileIn(contents)
    const store = new SharedBotHostStore(dir)
    await store.load()
    store.put(newSharedBotHostEntry({ shareId: 's', botId: 'b', botName: 'n', ownerName: 'o' }))
    await store.flushed()
    expect(read(dir)).toEqual(contents)
  })
})
