// The reply window against a stand-in platform: an accepted placeholder, a refused one, and one the
// platform never answers — for a normal answer and for a turn that could not start.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { Bot } from '../../shared/bot-types'
import { weComReplyAccount } from '../../shared/connector-bot-wecom-contract'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { WeComCredentialStore } from './wecom-credential-store'
import { WeComHostService } from './wecom-host-service'
import { WeComStateStore } from './wecom-state-store'
import {
  startFakeWeComServer,
  waitFor,
  type FakeFrame,
  type FakeWeComServer
} from './__tests__/fake-wecom-server'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const BOT_ID = 'wecom-bot-0001'
const OWNER = 'zhangsan'
const EXTERNAL_ID = `${BOT_ID}:single:${OWNER}`

function fakeSecretStore(): void {
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    encryptString: (plaintext) => Buffer.from(`ENC:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext) => ciphertext.subarray(4).toString('utf-8')
  })
}

function botRecord(): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host reads id, paused, members and wecomBots only.
  return { id: 'bot-a', name: 'Scout', paused: false, members: [], wecomBots: [] } as unknown as Bot
}

function filledRow(deliveryId: string): JournalConnectorReplyRow {
  return {
    account: weComReplyAccount(BOT_ID),
    deliveryId,
    conversation: { source: 'wecom', externalId: EXTERNAL_ID },
    sessionId: 's1',
    epoch: 'e1',
    messageId: `m-${deliveryId}`,
    queued: false,
    fill: { outcome: 'answered', answerDeliveryId: deliveryId, prose: 'All green.', filledAt: 1 }
  }
}

/** A field of a frame body, read without a cast: the stand-in only ever carries plain JSON. */
function fieldOf(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  return Object.entries(value).find(([name]) => name === key)?.[1]
}

function placeholderFrame(frame: FakeFrame): boolean {
  return fieldOf(fieldOf(frame.body, 'stream'), 'finish') === false
}

function finishedStream(frame: FakeFrame): boolean {
  return fieldOf(fieldOf(frame.body, 'stream'), 'finish') === true
}

describe('WeCom reply window against the platform', () => {
  const servers: FakeWeComServer[] = []
  const services: WeComHostService[] = []
  const dirs: string[] = []
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    fakeSecretStore()
  })

  afterEach(async () => {
    for (const service of services.splice(0)) {
      service.stop()
    }
    for (const server of servers.splice(0)) {
      await server.close()
    }
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function setup(options: { startThrows?: boolean; placeholderWaitMs?: number } = {}) {
    const server = await startFakeWeComServer()
    servers.push(server)
    const dir = mkdtempSync(join(tmpdir(), 'wecom-window-'))
    dirs.push(dir)
    const credentialStore = new WeComCredentialStore(join(dir, 'wecom', 'bots.enc'))
    const stateStore = new WeComStateStore(':memory:')
    const owed: JournalConnectorReplyRow[] = []
    const sent: string[] = []
    const journal: ConnectorReplyJournal = {
      read: async () => [],
      readOwed: async (account, after, limit) =>
        owed
          .filter((row) => row.account === account && !sent.includes(row.deliveryId))
          .filter((row) => after === null || row.deliveryId > after)
          .slice(0, limit),
      fillOutcomes: async () => true,
      sent: async (keys) => {
        keys.forEach((key) => sent.push(key.deliveryId))
      }
    }
    const starts: { deliveryId: string }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge uses only start, send and linkedChat.
    const seam = {
      linkedChat: () => null,
      start: async (_host: unknown, _key: unknown, deliveryId: string) => {
        if (options.startThrows) {
          throw new Error('chat store unavailable')
        }
        starts.push({ deliveryId })
        return { initial: { outcome: 'accepted' } }
      },
      send: async () => ({ outcome: 'accepted' })
    } as unknown as ExternalConversationSeam
    const service = new WeComHostService({
      userDataPath: dir,
      getBots: () => [botRecord()],
      isEnabled: () => true,
      credentialStore,
      stateStore,
      seam: () => seam,
      host: () => ({}),
      replyJournal: () => journal,
      wsUrl: server.url,
      reconnectBaseMs: 5,
      ...(options.placeholderWaitMs !== undefined
        ? { placeholderWaitMs: options.placeholderWaitMs }
        : {})
    })
    services.push(service)
    await service.start()
    service.connectBot(
      await credentialStore.saveBot({
        wecomBotId: BOT_ID,
        secret: 'secret-0001-aaaaaaaa',
        botId: 'bot-a',
        ownerWecomUserId: OWNER
      })
    )
    await waitFor(() => service.connectedBotIds().includes(BOT_ID))
    return { server, service, stateStore, owed, sent, starts }
  }

  function ask(server: FakeWeComServer, connection: number, msgid: string) {
    return server.pushMessage(server.connections[connection]!, {
      msgid,
      aibotid: BOT_ID,
      chattype: 'single',
      from: { userid: OWNER },
      msgtype: 'text',
      text: { content: 'is the build green?' }
    })
  }

  /** The frames this callback's req_id received, in order. */
  function framesFor(server: FakeWeComServer, reqId: string): FakeFrame[] {
    return server.replies.filter((frame) => frame.headers.req_id === reqId)
  }

  function msgtypeOf(frame: FakeFrame): string {
    return String(fieldOf(frame.body, 'msgtype') ?? '')
  }

  it('finishes the stream it opened when the platform accepted the placeholder', async () => {
    const { server, service, owed, sent, starts } = await setup()
    const { reqId } = ask(server, 0, 'msg-1')
    await waitFor(() => starts.length === 1)
    await waitFor(() => framesFor(server, reqId).length === 1)

    owed.push(filledRow('msg-1'))
    await service.repliesFilled()
    await waitFor(() => framesFor(server, reqId).length === 2)

    const frames = framesFor(server, reqId)
    expect(frames.map(msgtypeOf)).toEqual(['stream', 'stream'])
    expect(finishedStream(frames[1]!)).toBe(true)
    expect(sent).toEqual(['msg-1'])
  })

  it('answers with its own message when the platform refused the placeholder', async () => {
    const { server, service, owed, sent, starts } = await setup()
    server.setReplyPolicy((frame) => (placeholderFrame(frame) ? 'refuse' : 'ack'))
    const { reqId } = ask(server, 0, 'msg-2')
    await waitFor(() => starts.length === 1)
    await waitFor(() => framesFor(server, reqId).length === 1)

    owed.push(filledRow('msg-2'))
    await service.repliesFilled()
    await waitFor(() => framesFor(server, reqId).length === 2)

    const frames = framesFor(server, reqId)
    expect(frames.map(msgtypeOf)).toEqual(['stream', 'markdown'])
    expect(sent).toEqual(['msg-2'])
  })

  it('still finishes the stream when the ack for the placeholder lands a moment later', async () => {
    const { server, service, owed, sent, starts } = await setup({ placeholderWaitMs: 1_000 })
    server.holdPlaceholders()
    const { reqId } = ask(server, 0, 'msg-3')
    await waitFor(() => starts.length === 1)
    await waitFor(() => framesFor(server, reqId).length === 1)

    // The answer is owed while the platform's ack is still held; it lands as the delivery starts.
    owed.push(filledRow('msg-3'))
    const drained = service.repliesFilled()
    server.releaseHeldReplies()
    await drained
    await waitFor(() => sent.length === 1)

    const frames = framesFor(server, reqId)
    expect(frames.map(msgtypeOf)).toEqual(['stream', 'stream'])
    expect(finishedStream(frames[1]!)).toBe(true)
  })

  it('answers with its own message when the platform never acknowledges the placeholder', async () => {
    const { server, service, owed, sent, starts } = await setup({ placeholderWaitMs: 50 })
    server.setReplyPolicy((frame) => (placeholderFrame(frame) ? 'ignore' : 'ack'))
    const { reqId } = ask(server, 0, 'msg-4')
    await waitFor(() => starts.length === 1)
    await waitFor(() => framesFor(server, reqId).length === 1)

    owed.push(filledRow('msg-4'))
    await service.repliesFilled()
    // The SDK will not send the next frame on this req_id until its own ack timeout passes.
    await waitFor(() => sent.length === 1, 20_000)

    const frames = framesFor(server, reqId)
    expect(frames.map(msgtypeOf)).toEqual(['stream', 'markdown'])
    // One answer frame only, and it is never claimed as delivered before the platform's ack.
    expect(frames.filter((frame) => !placeholderFrame(frame))).toHaveLength(1)
  })

  it('tells the asker the turn could not start, replacing the accepted stream', async () => {
    const { server, starts } = await setup({ startThrows: true })
    const { reqId } = ask(server, 0, 'msg-5')
    await waitFor(() => framesFor(server, reqId).length === 2)

    expect(starts).toEqual([])
    const frames = framesFor(server, reqId)
    expect(frames.map(msgtypeOf)).toEqual(['stream', 'stream'])
    expect(finishedStream(frames[1]!)).toBe(true)
  })

  it('tells the asker in a message the platform accepts when the placeholder was refused', async () => {
    const { server } = await setup({ startThrows: true })
    server.setReplyPolicy((frame) => (placeholderFrame(frame) ? 'refuse' : 'ack'))
    const { reqId } = ask(server, 0, 'msg-6')
    await waitFor(() => framesFor(server, reqId).length === 2)

    // The placeholder was refused, so a finish on it would be refused too: the notice is its own message.
    const frames = framesFor(server, reqId)
    expect(frames.map(msgtypeOf)).toEqual(['stream', 'markdown'])
    expect(frames[1]!.body).toMatchObject({
      markdown: { content: expect.stringContaining('could not start') }
    })
  })

  it('keeps the receipt the placeholder got, so a restart still knows how to answer', async () => {
    const { server, stateStore, starts } = await setup()
    const { reqId } = ask(server, 0, 'msg-7')
    await waitFor(() => starts.length === 1)
    await waitFor(
      () => stateStore.getReplyBinding(EXTERNAL_ID, 'msg-7')?.placeholderAccepted === true
    )

    expect(stateStore.getReplyBinding(EXTERNAL_ID, 'msg-7')).toMatchObject({
      reqId,
      streamId: 'orca-msg-7'
    })
  })
})
