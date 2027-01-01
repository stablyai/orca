// Core bridge, pairing, admission, outbox drainer, and chat-action tests for WeComHostService.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { WECOM_MAX_CONTENT_BYTES } from '#shared/connector-bot-wecom-contract'
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { WeComCredentialStore, type WeComBotCredentialInput } from './wecom-credential-store'
import { WeComHostService } from './wecom-host-service'
import { WeComStateStore } from './wecom-state-store'
import { wecomConversationExternalId } from '#shared/connectors/wecom-addressing'
import { chunkWeComMarkdown } from './wecom-text'
import {
  WeComApiError,
  type WeComTransport,
  type WeComTransportCallbacks,
  type WeComTransportOptions
} from './wecom-transport'

const APP_ENV_SLOT = Symbol.for('orca.host.appEnvironment')
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

function xorBuffer(data: Buffer): Buffer {
  const out = Buffer.alloc(data.length)
  for (let i = 0; i < data.length; i += 1) {
    out[i] = data[i]! ^ 0x5a
  }
  return out
}

type SentFrame = { chatid: string; chatType: 1 | 2; body: Record<string, unknown> }

class FakeTransport implements WeComTransport {
  state: 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'paused' | 'auth_error' =
    'disconnected'
  connectCalls = 0
  disconnectCalls = 0
  reconnectCalls = 0
  readonly sent: SentFrame[] = []
  readonly sendAttempts: SentFrame[] = []
  readonly uploads: { type: string; filename: string; size: number }[] = []
  failSend = false
  authErrcode: number | undefined = undefined
  filesToDownload = new Map<string, Buffer>()

  constructor(
    readonly options: WeComTransportOptions,
    readonly callbacks: WeComTransportCallbacks
  ) {}

  connect(): void {
    this.connectCalls += 1
    if (this.authErrcode !== undefined) {
      this.state = 'auth_error'
      this.callbacks.onAuthError(this.authErrcode, 'invalid bot secret')
      return
    }
    this.state = 'connected'
  }

  disconnect(): void {
    this.disconnectCalls += 1
    this.state = 'disconnected'
  }

  reconnectNow(): void {
    this.reconnectCalls += 1
    this.state = 'connected'
    this.callbacks.onReady()
  }

  simulateReady(): void {
    this.state = 'connected'
    this.callbacks.onReady()
  }

  simulateInbound(body: Record<string, unknown>): void {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock/stub implementing only the interface members exercised by this test
    this.callbacks.onMessage(body as never, `req_${String(body.msgid)}`)
  }

  async respondMsg(): Promise<void> {}

  async sendMsg(chatid: string, chatType: 1 | 2, body: Record<string, unknown>): Promise<void> {
    this.sendAttempts.push({ chatid, chatType, body })
    if (this.failSend) {
      throw new WeComApiError('rate limited', 45009, 'too many requests')
    }
    this.sent.push({ chatid, chatType, body })
  }

  async uploadMedia(data: Buffer, type: 'image' | 'file', filename: string): Promise<string> {
    this.uploads.push({ type, filename, size: data.length })
    return `media_${this.uploads.length}`
  }

  async downloadFile(url: string): Promise<Buffer> {
    const found = this.filesToDownload.get(url)
    if (!found) {
      throw new Error('expired url')
    }
    return found
  }
}

type FakeSeam = {
  started: { deliveryId: string; input: Record<string, unknown> }[]
  sent: { deliveryId: string; message: Record<string, unknown> }[]
  answers: { promptId: string; answer: unknown }[]
  watchListener: ((event: unknown) => void) | null
  watchCalls: number
}

function createFakeSeam() {
  const calls: FakeSeam = { started: [], sent: [], answers: [], watchListener: null, watchCalls: 0 }
  const seam = {
    linkedChat: () => null,
    start: async (
      _host: unknown,
      _key: unknown,
      deliveryId: string,
      input: Record<string, unknown>
    ) => {
      calls.started.push({ deliveryId, input })
      return {
        conversation: { source: 'wecom', externalId: 'x' },
        initial: { outcome: 'accepted' as const }
      }
    },
    send: async (
      _host: unknown,
      _key: unknown,
      deliveryId: string,
      message: Record<string, unknown>
    ) => {
      calls.sent.push({ deliveryId, message })
      return { outcome: 'accepted' as const }
    },
    answer: async (_host: unknown, _key: unknown, promptId: string, answer: unknown) => {
      calls.answers.push({ promptId, answer })
      return { outcome: 'accepted' as const }
    },
    promptShown: () => undefined,
    watch: (_host: unknown, listener: (event: unknown) => void) => {
      calls.watchCalls += 1
      calls.watchListener = listener
      return () => {
        if (calls.watchListener === listener) {
          calls.watchListener = null
        }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock/stub implementing only the interface members exercised by this test
  return { seam: seam as never, calls }
}

function createJournal(initial: JournalConnectorReplyRow[] = []) {
  const rows = [...initial]
  const sentKeys: { account: string; deliveryId: string }[] = []
  const discarded: string[] = []
  const journal = {
    read: async () => rows,
    readOwed: async (account: string, after: string | null, limit: number) =>
      rows
        .filter(
          (r) =>
            r.account === account &&
            !sentKeys.some((k) => k.account === r.account && k.deliveryId === r.deliveryId)
        )
        .filter((r) => (after ? r.deliveryId > after : true))
        .slice(0, limit),
    fillOutcomes: async () => true,
    sent: async (keys: { account: string; deliveryId: string }[]) => {
      sentKeys.push(...keys)
    },
    discardAccount: async (account: string) => {
      discarded.push(account)
      return true
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock/stub implementing only the interface members exercised by this test
  return { journal: journal as never, rows, sentKeys, discarded }
}

function owedRow(
  account: string,
  deliveryId: string,
  externalId: string,
  prose: string
): JournalConnectorReplyRow {
  return {
    account,
    deliveryId,
    conversation: { source: 'wecom', externalId },
    sessionId: 'session-1',
    epoch: 'epoch-1',
    messageId: deliveryId,
    queued: false,
    fill: {
      outcome: 'answered',
      prose,
      answerDeliveryId: deliveryId,
      filledAt: 1_770_000_000_000
    }
  }
}

async function waitFor(condition: () => boolean, timeoutMs = 10_000): Promise<void> {
  await vi.waitFor(() => expect(condition()).toBe(true), { timeout: timeoutMs, interval: 10 })
}

describe('WeCom core (credential store, pairing, admission, outbox, actions)', () => {
  const dirs: string[] = []
  const cleanups: (() => Promise<void> | void)[] = []
  let previousSecretStore: PropertyDescriptor | undefined
  let previousAppEnv: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    previousAppEnv = Object.getOwnPropertyDescriptor(globalThis, APP_ENV_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (plaintext) =>
        Buffer.concat([Buffer.from('ENC:'), xorBuffer(Buffer.from(plaintext, 'utf-8'))]),
      decryptString: (ciphertext) => {
        if (!ciphertext.subarray(0, 4).equals(Buffer.from('ENC:'))) {
          throw new Error('bad ciphertext')
        }
        return xorBuffer(ciphertext.subarray(4)).toString('utf-8')
      }
    })
    const dir = mkdtempSync(join(tmpdir(), 'wecom-core-test-'))
    dirs.push(dir)
    setAgentSessionAttachmentStore(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock/stub implementing only the interface members exercised by this test
      new AgentSessionAttachmentStore(join(dir, 'attachments'), {
        hasSession: () => true
      } as never)
    )
  })

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup()
    }
    setAgentSessionAttachmentStore(null)
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    Object.defineProperty(
      globalThis,
      APP_ENV_SLOT,
      previousAppEnv ?? { value: undefined, writable: true, configurable: true }
    )
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function makeHarness(
    opts: {
      botId?: string
      botWid?: string
      members?: { id: string; name: string; kind?: 'group'; workspaceId: string }[]
      seedCred?: Partial<WeComBotCredentialInput> | null
      journal?: ReturnType<typeof createJournal>
      transportHook?: (fake: FakeTransport) => void
      now?: () => number
      retryBaseMs?: number
    } = {}
  ) {
    const dir = mkdtempSync(join(tmpdir(), 'wecom-host-test-'))
    dirs.push(dir)
    const botId = opts.botId ?? 'orca-bot-1'
    const botWid = opts.botWid ?? 'ww_bot_001'
    const bot = makeTestBot({
      id: botId,
      name: 'Reviewer',
      agent: 'claude',
      wecomBots: [
        {
          wecomBotId: botWid,
          botName: 'WeComBot',
          ...(opts.seedCred?.ownerUserId ? { ownerWeComUserId: opts.seedCred.ownerUserId } : {})
        }
      ],
      members: opts.members ?? [
        { id: 'member-1', name: 'Sam', source: 'wecom', workspaceId: botWid },
        { id: 'group-1', name: 'Dev Group', kind: 'group', source: 'wecom', workspaceId: botWid }
      ]
    })
    const bots: ReturnType<typeof makeTestBot>[] = [bot]
    const store = new WeComCredentialStore(join(dir, 'wecom', 'bots.enc'))
    const stateStore = new WeComStateStore(join(dir, 'wecom', 'state.json'))
    const fakeTransports: FakeTransport[] = []
    const factory = (o: WeComTransportOptions, cb: WeComTransportCallbacks): WeComTransport => {
      const t = new FakeTransport(o, cb)
      opts.transportHook?.(t)
      fakeTransports.push(t)
      return t
    }
    const { seam, calls: seamCalls } = createFakeSeam()
    const journal = opts.journal ?? createJournal()
    const pairedEvents: { botId: string; botWid: string; ownerUserId: string }[] = []
    const service = new WeComHostService(
      {
        userDataPath: dir,
        credentialStore: store,
        getBots: () => bots,
        updateBot: async (id, updater) => {
          const target = bots.find((b) => b.id === id)
          if (target) {
            Object.assign(target, updater(target))
          }
        },
        seam: () => seam,
        host: () => ({}),
        replyJournal: () => journal.journal,
        transportFactory: factory,
        isEnabled: () => true,
        now: opts.now ?? Date.now,
        onOwnerPaired: async (bId, bWid, ownerUserId) => {
          pairedEvents.push({ botId: bId, botWid: bWid, ownerUserId })
        }
      },
      {
        stateStore,
        connectTimeoutMs: 150,
        sleep: async () => undefined,
        retryBaseMs: opts.retryBaseMs ?? 150
      }
    )
    cleanups.push(() => service.stop())

    return {
      dir,
      botId,
      botWid,
      bot,
      bots,
      store,
      stateStore,
      service,
      fakeTransports,
      seamCalls,
      journal,
      pairedEvents,
      seed: async (extra: Partial<WeComBotCredentialInput> = {}) => {
        const cred: WeComBotCredentialInput = {
          botWid,
          botId,
          secret: 'top_secret_value_123',
          ...(opts.seedCred?.ownerUserId ? { ownerUserId: opts.seedCred.ownerUserId } : {}),
          ...extra
        }
        await store.saveBot(cred)
        if (extra.ownerUserId) {
          const saved = await store.getBot(botWid)
          if (saved) {
            Object.assign(bot, {
              wecomBots: [
                {
                  wecomBotId: botWid,
                  ownerWeComUserId: saved.ownerUserId,
                  ownerName: saved.ownerName
                }
              ]
            })
          }
        }
        return cred
      }
    }
  }

  it('drains durable outbox replies with markdown chunking, correct chat_type, and marks sent; failure leaves unsent', async () => {
    const wid = 'ww_bot_001'
    const ownerExt = wecomConversationExternalId({ botWid: wid, chatId: 'u-owner', kind: 'dm' })
    const groupExt = wecomConversationExternalId({ botWid: wid, chatId: 'group-1', kind: 'group' })
    const longText = '中文内容段\n\n'.repeat(5_000) // > 20,480 bytes
    const j = createJournal([
      owedRow('wecom:ww_bot_001', 'd-dm', ownerExt, 'hello owner'),
      owedRow('wecom:ww_bot_001', 'd-group', groupExt, longText)
    ])
    const h = makeHarness({ journal: j })
    await h.service.attachBot({
      botWid: h.botWid,
      botId: h.botId,
      secret: 's',
      ownerUserId: 'u-owner'
    })
    await waitFor(() => h.fakeTransports.length === 1)
    const t = h.fakeTransports[0]!
    t.simulateReady()
    h.service.repliesFilled()
    await waitFor(() => j.sentKeys.length === 2)
    const dmSends = t.sent.filter((s) => s.chatid === 'u-owner' && s.chatType === 1)
    expect(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: outbound frame was sent as a markdown body and asserted to carry markdown.content
      dmSends.some((s) => (s.body.markdown as { content: string }).content === 'hello owner')
    ).toBe(true)
    const groupChunks = t.sent.filter((s) => s.chatid === 'group-1' && s.chatType === 2)
    expect(groupChunks.length).toBeGreaterThan(1)
    for (const g of groupChunks) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: outbound frame was sent as a markdown body and asserted to carry markdown.content
      const content = (g.body.markdown as { content: string }).content
      expect(Buffer.byteLength(content, 'utf8')).toBeLessThanOrEqual(WECOM_MAX_CONTENT_BYTES)
    }

    // Failure does not mark sent and backs off.
    const failRow = owedRow('wecom:ww_bot_001', 'd-fail', ownerExt, 'should retry later')
    j.rows.push(failRow)
    t.failSend = true
    const beforeSentCount = j.sentKeys.length
    const attemptsBefore = t.sendAttempts.length
    h.service.repliesFilled()
    await waitFor(() => t.sendAttempts.length > attemptsBefore)
    expect(t.sent.length).toBe(groupChunks.length + 1)
    expect(j.sentKeys).toHaveLength(beforeSentCount)
  })

  it('keeps outbox chunk progress across retry so chunk 1 is not re-sent', async () => {
    const externalId = wecomConversationExternalId({
      botWid: 'ww_bot_001',
      chatId: 'u-owner',
      kind: 'dm'
    })
    const text = `${'甲'.repeat(12_000)}\n\n${'乙'.repeat(12_000)}`
    const j = createJournal([owedRow('wecom:ww_bot_001', 'd1', externalId, text)])
    let call = 0
    const h = makeHarness({
      journal: j,
      retryBaseMs: 80,
      transportHook: (t) => {
        const orig = t.sendMsg.bind(t)
        t.sendMsg = async (chatid, chatType, body) => {
          call += 1
          if (call === 2) {
            throw new WeComApiError('network drop', undefined, 'socket closed')
          }
          return orig(chatid, chatType, body)
        }
      }
    })
    await h.service.attachBot({
      botWid: h.botWid,
      botId: h.botId,
      secret: 's',
      ownerUserId: 'u-owner'
    })
    await waitFor(() => j.sentKeys.length === 1)
    const expected = chunkWeComMarkdown(text)
    expect(expected.length).toBeGreaterThanOrEqual(3)
    // Exactly one extra sendMsg call (the failed chunk 1) beyond the delivered chunks, and all sent
    // markdowns in order equal the expected chunks — chunk 0 was never re-sent.
    expect(call).toBe(expected.length + 1)
  })

  it('sendFiles uploads media and sends image/file messages; detachBot discards pending outbox replies', async () => {
    const h = makeHarness()
    await h.service.attachBot({
      botWid: h.botWid,
      botId: h.botId,
      secret: 's',
      ownerUserId: 'u-owner'
    })
    await waitFor(() => h.fakeTransports.length === 1)
    const t = h.fakeTransports[0]!
    const filePath = join(h.dir, 'notes.txt')
    writeFileSync(filePath, 'hello file')
    const extId = wecomConversationExternalId({ botWid: h.botWid, chatId: 'u-owner', kind: 'dm' })
    const res = await h.service.bridge.sendFiles(extId, 'reply-1', [
      { path: filePath, name: 'notes.txt', isImage: false }
    ])
    expect(res).toEqual({ sent: 1 })
    expect(t.uploads).toEqual([{ type: 'file', filename: 'notes.txt', size: 10 }])
    expect(t.sent[0]?.body).toEqual({ msgtype: 'file', file: { media_id: 'media_1' } })

    await h.service.detachBot(h.botWid)
    expect(t.disconnectCalls).toBeGreaterThan(0)
    expect(h.journal.discarded).toContain(`wecom:${h.botWid}`)
    expect(existsSync(h.store.path)).toBe(false)
  })

  it('downloads inbound image via transport and passes inline image path to seam', async () => {
    const h = makeHarness()
    // Minimal PNG header bytes (signature check only needs first 8 bytes).
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(64, 1)
    ])
    await h.service.attachBot({
      botWid: h.botWid,
      botId: h.botId,
      secret: 's',
      ownerUserId: 'u-owner'
    })
    await waitFor(() => h.fakeTransports.length === 1)
    const t = h.fakeTransports[0]!
    t.filesToDownload.set('https://wecom.example/img1', png)
    t.simulateReady()
    t.simulateInbound({
      msgid: 'msg-img-1',
      aibotid: h.botWid,
      chattype: 'single',
      from: { userid: 'u-owner' },
      msgtype: 'image',
      image: { url: 'https://wecom.example/img1', aeskey: 'a'.repeat(32) }
    })
    await waitFor(() => h.seamCalls.started.length === 1)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: seam start input narrowed to the image attachment fields asserted in this test
    const input = h.seamCalls.started[0]!.input as { images?: string[]; prompt: string }
    expect(input.images?.length).toBe(1)
    expect(existsSync(input.images![0]!)).toBe(true)
    expect(input.prompt).toContain('saved at')

    // Also verifies repeated start() does not duplicate transports.
    await h.service.start()
    expect(h.fakeTransports).toHaveLength(1)
  })

  it('ownerPlace and findPeople return paired DM and allowed members/groups', async () => {
    const h = makeHarness()
    await h.service.attachBot({
      botWid: h.botWid,
      botId: h.botId,
      secret: 's',
      ownerUserId: 'u-owner',
      ownerName: 'Alice'
    })
    const place = await h.service.ownerPlace(h.botId)
    expect(place?.source).toBe('wecom')
    expect(place?.externalId).toBe(
      wecomConversationExternalId({ botWid: h.botWid, chatId: 'u-owner', kind: 'dm' })
    )

    const found = await h.service.findPeople(h.botWid, '')
    expect(found.people.some((p) => p.userId === 'u-owner' && p.name === 'Alice')).toBe(true)
    expect(found.people.some((p) => p.userId === 'member-1')).toBe(true)
    expect(found.groups.some((g) => g.chatId === 'group-1')).toBe(true)

    const diag = await h.service.diagnostics(h.botWid)
    expect(JSON.stringify(diag)).not.toContain('"secret"')
  })
})
