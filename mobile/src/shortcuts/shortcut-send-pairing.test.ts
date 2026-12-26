import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as z from 'zod'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { PhoneBot } from '../bots/core/host-bots-operations'
import type { HostProfile } from '../host-catalog/host-profile'
import type { SendRequestOptions } from '../transport/rpc/unvalidated-rpc-request-port'
import { shortcutBotSnapshotSchema, type ShortcutBot } from './shortcut-bots'

// What the phone keeps while Orca is closed.
type Phone = {
  storage: Map<string, string>
  keychain: Map<string, string>
  bots: string | null
  sends: Record<string, unknown>[]
}
const phone = vi.hoisted((): Phone => ({
  storage: new Map(),
  keychain: new Map(),
  bots: null,
  sends: []
}))
const app = vi.hoisted((): { changed: (state: string) => void } => ({ changed: () => {} }))

vi.mock('../../modules/orca-shortcuts/src/index', () => ({
  OrcaShortcuts: {
    readBots: () => phone.bots,
    saveBots: (bots: string) => {
      phone.bots = bots
    },
    pendingSends: () => JSON.stringify(phone.sends),
    noteTry: (id: string, sessionId: string | null) => {
      const tried = { triedSessionId: sessionId ?? undefined }
      phone.sends = phone.sends.map((send) => (send.id === id ? { ...send, ...tried } : send))
    },
    finishSend: (id: string) => {
      phone.sends = phone.sends.filter((send) => send.id !== id)
    }
  }
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => phone.storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void phone.storage.set(key, value),
    removeItem: async (key: string) => void phone.storage.delete(key),
    multiGet: async (keys: string[]) => keys.map((key) => [key, phone.storage.get(key) ?? null])
  }
}))
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0,
  getItemAsync: async (key: string) => phone.keychain.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void phone.keychain.set(key, value),
  deleteItemAsync: async (key: string) => void phone.keychain.delete(key)
}))
vi.mock('expo-crypto', () => ({
  getRandomValues: <T extends Uint8Array<ArrayBuffer>>(bytes: T): T => crypto.getRandomValues(bytes)
}))
vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: {
    addEventListener: (_type: string, listener: (state: string) => void) => {
      app.changed = listener
      return { remove: () => {} }
    }
  }
}))

const KEY = 'a2V5'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list saves only fields Ada has.
const BOTS = [
  { id: 'ada', name: 'Ada', folderWorkspaceId: 'folder-ada', avatar: null }
] as unknown as PhoneBot[]

const sendParams = z.object({
  envelope: z.object({ clientOperationId: z.string() }),
  body: z.object({ blocks: z.tuple([z.object({ text: z.string() })]) })
})

const savedRows = z.array(z.record(z.string(), z.unknown()))

let close = () => {}

/** Starts Orca afresh over what the phone kept; with `answers` false no message gets through. */
async function launch({ answers = true, readsSends = true } = {}) {
  close()
  vi.resetModules()
  const hosts = await import('../host-catalog/host-store')
  const { recoverMobileRelayPairing } = await import('../pairing/mobile-relay-pairing-recovery')
  const { publishHostBots } = await import('../bots/core/host-bot-store')
  const { refreshShortcutSends } = await import('./pending-shortcut-sends')
  const { startShortcutBotSnapshot } = await import('./shortcut-bot-snapshot')
  const { startShortcutSendRunner } = await import('./shortcut-send-runner')
  const { markRpcDeliveryUnknown } = await import('../transport/rpc/rpc-delivery-ambiguity')
  const mac = { answers, loses: false }
  const received: string[] = []
  const finished: string[] = []
  const client = createFakeRpcClient()
  client.sendRequest = async (method: string, params?: unknown, options?: SendRequestOptions) => {
    options?.beforeSend?.()
    if (method === 'status.get') {
      return rpcSuccess('status', { capabilities: [] })
    }
    if (!mac.answers) {
      throw new Error('not connected')
    }
    if (method === 'bots.chat.open') {
      return rpcSuccess('open', { sessionId: 'home' })
    }
    const { envelope, body } = sendParams.parse(params)
    received.push(body.blocks[0].text)
    if (mac.loses) {
      throw markRpcDeliveryUnknown(new Error('timed out'))
    }
    const submission = { dispatchState: 'accepted', reason: null }
    const value = { clientMessageId: envelope.clientOperationId, submission }
    return rpcSuccess('send', { ok: true, replayed: false, value })
  }
  const stopList = startShortcutBotSnapshot({
    getAllClients: () => [],
    getKnownState: () => 'disconnected',
    subscribeAllHosts: () => () => {},
    subscribeHostState: () => () => {}
  })
  const stopRunner = startShortcutSendRunner({
    openHome: () => {},
    client: () => client,
    isConnected: () => true,
    subscribeHost: () => () => {},
    waiting: () => {},
    finished: (send, outcome) => void finished.push(`${send.text}: ${outcome.kind}`)
  })
  close = () => {
    stopList()
    stopRunner()
  }
  publishHostBots('mac\nlocal', { bots: [...BOTS], hideBotCreated: false })
  if (readsSends) {
    refreshShortcutSends()
  }
  return {
    ...hosts,
    recoverMobileRelayPairing,
    mac,
    received,
    finished,
    refreshShortcutSends,
    settle: () => vi.advanceTimersByTimeAsync(60_000),
    /** Leaving Orca saves the picker's bots. */
    leave: async () => {
      app.changed('background')
      await vi.advanceTimersByTimeAsync(0)
    }
  }
}

function pairing(id: string, deviceToken = 'token'): HostProfile {
  const endpoint = 'ws://10.0.0.2:6768'
  return { id, name: 'Test Mac', endpoint, deviceToken, publicKeyB64: KEY, lastConnected: 1 }
}

const pickerBots = (): readonly ShortcutBot[] =>
  shortcutBotSnapshotSchema.parse(JSON.parse(phone.bots ?? '{}')).bots

/** As the shortcut does, perhaps with Orca closed: the message carries the saved bot it was made for. */
function runShortcut(text: string): void {
  const [bot] = pickerBots()
  phone.sends.push({ id: randomUUID(), bot, text, createdAt: Date.now() })
}

/** Puts the phone’s data back to how it was saved before pairings had ids. */
function forgetPairingIds(): void {
  const hosts = savedRows.parse(JSON.parse(phone.storage.get('orca:hosts') ?? '[]'))
  phone.storage.set('orca:hosts', JSON.stringify(hosts.map(({ pairingId: _id, ...host }) => host)))
  const bots = pickerBots().map(({ pairingId: _id, ...bot }) => bot)
  phone.bots = JSON.stringify({ savedAt: 0, bots })
}

beforeEach(async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 18) })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  phone.storage.clear()
  phone.keychain.clear()
  phone.bots = null
  phone.sends = []
  const orca = await launch()
  await orca.savePairedHost(pairing('mac'))
  await orca.leave()
})

afterEach(() => {
  close()
  close = () => {}
  vi.useRealTimers()
})

it('should not send an old message after a restart when a pairing under way outlived the removal', async () => {
  let orca = await launch({ answers: false })
  runShortcut('before')
  orca.refreshShortcutSends()
  await vi.advanceTimersByTimeAsync(0)
  const underWay = await orca.resolvePairingHostIdentity(KEY, 'new-id')
  expect(underWay.id).toBe('mac')
  await orca.removeHost('mac')
  await orca.savePairedHost(pairing(underWay.id, 'next token'))
  orca = await launch()
  await orca.settle()
  expect(orca.received).toEqual([])
  expect(orca.finished).toEqual(['before: unpaired'])

  await orca.leave()
  runShortcut('after')
  orca = await launch()
  await orca.settle()
  expect(orca.received).toEqual(['after'])
  expect(orca.finished).toEqual(['after: delivered'])
})

it('should not send an old message when the removed computer’s pairing finishes at the next launch', async () => {
  runShortcut('before')
  let orca = await launch({ answers: false })
  const { createMobileRelayPairingJournal } =
    await import('../pairing/mobile-relay-pairing-journal')
  const journalStore = await import('../pairing/mobile-relay-pairing-journal-store')
  const { id, name } = await orca.resolvePairingHostIdentity(KEY, 'new-id')
  const relay = {
    v: 1 as const,
    directorUrl: 'https://director.example.test',
    cellUrl: 'https://relay.example.test',
    assignmentEpoch: 1,
    relayHostId: 'RelayHostId12345',
    e2eeFraming: 2 as const
  }
  const journal = createMobileRelayPairingJournal({
    offer: {
      v: 2,
      endpoint: 'ws://10.0.0.2:6768',
      deviceToken: 'next token',
      publicKeyB64: KEY,
      relay: { ...relay, inviteToken: 'A'.repeat(43), inviteExpiresAt: Date.now() + 300_000 }
    },
    hostId: id,
    hostName: name
  })
  await journalStore.saveMobileRelayPairingJournal(journal)
  await orca.removeHost('mac')

  // The pairing finishes before the waiting messages are looked at.
  orca = await launch({ readsSends: false })
  const result = await orca.recoverMobileRelayPairing({
    connectRelay: () => ({
      sendRequest: async () =>
        rpcSuccess('endpoints', {
          v: 1,
          relay,
          installStatus: {
            v: 1,
            reqId: journal.metadata.installReqId,
            state: 'committed',
            result: {
              v: 1,
              reqId: journal.metadata.installReqId,
              authorizationMode: 'relay-basis',
              currentVersion: 1,
              resumeExpiresAt: Date.now() + 300_000
            }
          }
        }),
      close: () => {}
    })
  })
  expect(result).toBe('recovered')
  expect((await orca.loadHosts()).map((host) => host.id)).toEqual(['mac'])
  orca = await launch()
  await orca.settle()
  expect(orca.received).toEqual([])
  expect(orca.finished).toEqual(['before: unpaired'])
})

it('should still send a waiting message when its computer is paired again without being removed', async () => {
  runShortcut('before')
  let orca = await launch({ answers: false })
  await orca.savePairedHost(pairing('mac', 'next token'))
  await orca.updateHostNameAndEndpoint('mac', { personalName: 'Renamed Mac' })
  orca = await launch()
  await orca.settle()
  expect(orca.finished).toEqual(['before: delivered'])
})

it('should say a message may have been sent when it was tried under a pairing that ended', async () => {
  runShortcut('before')
  let orca = await launch()
  orca.mac.loses = true
  await vi.advanceTimersByTimeAsync(0)
  expect(orca.received).toEqual(['before'])
  await orca.removeHost('mac')
  await orca.savePairedHost(pairing('mac'))
  orca = await launch()
  await orca.settle()
  expect(orca.received).toEqual([])
  expect(orca.finished).toEqual(['before: maybe-sent'])
})

it('should send a message saved before pairings had ids when its computer is still paired', async () => {
  forgetPairingIds()
  runShortcut('before')
  let orca = await launch()
  await orca.settle()
  expect(orca.finished).toEqual(['before: delivered'])
  await orca.leave()
  expect(pickerBots()).toHaveLength(1)

  // Paired again in the newer build, it still has no id, so nothing already waiting is lost.
  runShortcut('waiting')
  orca = await launch({ answers: false })
  await orca.savePairedHost(pairing('mac', 'next token'))
  orca = await launch()
  await orca.settle()
  expect(orca.finished).toEqual(['waiting: delivered'])
})

it('should not send a message saved before pairings had ids when its computer was removed since', async () => {
  forgetPairingIds()
  runShortcut('before')
  let orca = await launch({ answers: false })
  await orca.removeHost('mac')
  await orca.savePairedHost(pairing('mac'))
  orca = await launch()
  await orca.settle()
  expect(orca.received).toEqual([])
  expect(orca.finished).toEqual(['before: unpaired'])
})
