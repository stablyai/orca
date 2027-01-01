// Core bridge, pairing, admission, outbox drainer, and chat-action tests for WeComHostService.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
import { wecomChatActions } from './wecom-actions'
import { WeComStateStore } from './wecom-state-store'
import { wecomConversationExternalId, wecomPlaceRef } from '#shared/connectors/wecom-addressing'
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
  readonly uploads: { type: string; filename: string; size: number }[] = []
  failSend = false
  authErrcode: number | undefined = undefined
  filesToDownload = new Map<string, Buffer>()

  silentConnect = false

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
    if (!this.silentConnect) {
      this.callbacks.onStateChange('connected')
      this.callbacks.onReady()
    }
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

async function flushMicrotasks(): Promise<void> {
  // ast-grep-ignore: test-no-real-time-wait -- negative assertion window for inbound messages that must not be delivered
  await new Promise((resolve) => setTimeout(resolve, 20))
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

  it('encrypts credentials on disk, round-trips updates, recovers overwrite and deletes file when empty', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wecom-cred-test-'))
    dirs.push(dir)
    const path = join(dir, 'wecom', 'bots.enc')
    const store = new WeComCredentialStore(path)
    await store.saveBot({
      botWid: 'wid-1',
      botId: 'b1',
      secret: 'super-secret-token',
      ownerUserId: 'u1'
    })
    const raw = readFileSync(path, 'utf8')
    expect(raw).not.toContain('super-secret-token')

    const loaded = await store.getBot('wid-1')
    expect(loaded?.secret).toBe('super-secret-token')
    const firstInstallation = loaded?.installationId
    await store.updateBot('wid-1', { ownerName: 'Alice' })
    const updated = await store.getBot('wid-1')
    expect(updated?.installationId).toBe(firstInstallation)
    expect(updated?.ownerName).toBe('Alice')

    // overwriteWithBot replaces a corrupt file and only keeps the new bot.
    writeFileSync(path, 'corrupted-ciphertext')
    await store.overwriteWithBot({ botWid: 'wid-2', botId: 'b2', secret: 'fresh-secret' })
    expect((await store.listBots()).map((b) => b.botWid)).toEqual(['wid-2'])

    await store.saveBot({ botWid: 'wid-3', botId: 'b2', secret: 'another-secret' })
    await store.deleteBot('wid-2')
    expect(existsSync(path)).toBe(true)
    await store.deleteBot('wid-3')
    expect(existsSync(path)).toBe(false)
  })

  it('connectWithCredentials returns pending_claim, claims owner via DM code, writes link & fires onOwnerPaired, ignores stranger', async () => {
    const h = makeHarness({ members: [] })
    const res = await h.service.connectWithCredentials({
      botId: h.botId,
      botWid: h.botWid,
      secret: 'secret-key-1'
    })
    expect(res.status).toBe('pending_claim')
    if (res.status !== 'pending_claim') {
      return
    }
    expect(res.code).toMatch(/^\d{6}$/)
    expect(h.bot.wecomBots).toEqual([{ wecomBotId: h.botWid }])
    await waitFor(() => h.fakeTransports.length === 1)
    const t = h.fakeTransports[0]!

    // Unrelated text before pairing never reaches seam.
    t.simulateInbound({
      msgid: 'm0',
      aibotid: h.botWid,
      chattype: 'single',
      from: { userid: 'u-stranger' },
      msgtype: 'text',
      text: { content: 'hello' }
    })
    await flushMicrotasks()
    expect(h.seamCalls.started).toHaveLength(0)
    expect(t.sent.some((s) => s.chatid === 'u-stranger' && s.chatType === 1)).toBe(true)
    expect(h.pairedEvents).toHaveLength(0)

    // Correct 6-digit code claims owner and writes bot record.
    t.simulateInbound({
      msgid: 'm1',
      aibotid: h.botWid,
      chattype: 'single',
      from: { userid: 'u-owner' },
      msgtype: 'text',
      text: { content: ` ${res.code} ` }
    })
    await waitFor(() => h.pairedEvents.length === 1)
    expect(h.pairedEvents[0]).toEqual({ botId: h.botId, botWid: h.botWid, ownerUserId: 'u-owner' })
    expect(h.bot.wecomBots?.[0]?.ownerWeComUserId).toBe('u-owner')
    expect(h.seamCalls.started).toHaveLength(0)
    expect(await h.service.getCredential(h.botWid)).toMatchObject({ ownerUserId: 'u-owner' })

    const claim = await h.service.claimState(h.botWid)
    expect(claim.code).toBeUndefined()
    expect(claim.bot?.ownerWeComUserId).toBe('u-owner')
    expect(await h.service.completePairing(h.botWid)).toMatchObject({ paired: true })

    // Stranger without Who can ask is refused by admission, not delivered.
    t.simulateInbound({
      msgid: 'm2',
      aibotid: h.botWid,
      chattype: 'single',
      from: { userid: 'u-stranger' },
      msgtype: 'text',
      text: { content: 'let me in' }
    })
    await flushMicrotasks()
    expect(h.seamCalls.started).toHaveLength(0)
  })

  it('connectWithCredentials rolls back wrong secret on onAuthError and restores prior credentials', async () => {
    const h = makeHarness()
    await h.service.attachBot({
      botWid: h.botWid,
      botId: h.botId,
      secret: 'good-secret',
      ownerUserId: 'u-owner'
    })
    // Point factory's next transport to emit auth error.
    const badFactory = (_o: unknown, cb: WeComTransportCallbacks): WeComTransport => {
      const fake = new FakeTransport({ botId: h.botWid, secret: 'bad', wsUrl: 'wss://test' }, cb)
      fake.authErrcode = 40001
      h.fakeTransports.push(fake)
      return fake
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: constructs a fresh WeComHostService with the same class as the test harness instance
    const svc = new (h.service.constructor as typeof WeComHostService)(
      {
        userDataPath: h.dir,
        credentialStore: h.store,
        getBots: () => h.bots,
        updateBot: async () => undefined,
        seam: () => null,
        host: () => ({}),
        transportFactory: badFactory,
        isEnabled: () => true
      },
      { stateStore: h.stateStore, connectTimeoutMs: 500 }
    )
    cleanups.push(() => svc.stop())
    const result = await svc.connectWithCredentials({
      botId: h.botId,
      botWid: h.botWid,
      secret: 'wrong-secret'
    })
    expect(result).toEqual({ status: 'auth_error', error: 'wecom_credentials_rejected' })
    // New service rolled back bad cred and restored previous stored secret.
    expect((await h.store.getBot(h.botWid))?.secret).toBe('good-secret')
  })

  it('rejects botWid owned by another Orca bot with wecom_bot_id_in_use', async () => {
    const h = makeHarness()
    await h.seed({ ownerUserId: 'u-owner' })
    await h.service.attachBot({
      botWid: h.botWid,
      botId: h.botId,
      secret: 's1',
      ownerUserId: 'u-owner'
    })
    await expect(
      h.service.attachBot({ botWid: h.botWid, botId: 'other-orca-bot', secret: 's2' })
    ).rejects.toThrow('wecom_bot_id_in_use')
    const otherBot = makeTestBot({ id: 'other-orca-bot', name: 'Other', wecomBots: [] })
    h.bots.push(otherBot)
    const res = await h.service.connectWithCredentials({
      botId: 'other-orca-bot',
      botWid: h.botWid,
      secret: 's2'
    })
    expect(res).toEqual({ status: 'auth_error', error: 'wecom_bot_id_in_use' })
  })

  it('delivers admitted owner/member/group messages to seam with wecom reply account and msgid deliveryId', async () => {
    const h = makeHarness()
    await h.seed({ ownerUserId: 'u-owner' })
    await h.service.attachBot({
      botWid: h.botWid,
      botId: h.botId,
      secret: 's',
      ownerUserId: 'u-owner'
    })
    await h.service.start()
    const t = h.fakeTransports[0]!
    t.simulateReady()

    t.simulateInbound({
      msgid: 'msg-owner-1',
      aibotid: h.botWid,
      chattype: 'single',
      from: { userid: 'u-owner' },
      msgtype: 'text',
      text: { content: 'Fix this bug' }
    })
    await waitFor(() => h.seamCalls.started.length === 1)
    expect(h.seamCalls.started[0]?.deliveryId).toBe('msg-owner-1')
    expect(h.seamCalls.started[0]?.input.prompt).toBe('Fix this bug')
    expect(h.seamCalls.started[0]?.input.reply).toMatchObject({ account: `wecom:${h.botWid}` })

    // Group member allowed via group Who can ask + @ prefix stripped.
    t.simulateInbound({
      msgid: 'msg-group-1',
      aibotid: h.botWid,
      chattype: 'group',
      chatid: 'group-1',
      from: { userid: 'someone-else' },
      msgtype: 'text',
      text: { content: '@WeComBot 查一下构建状态' }
    })
    await waitFor(() => h.seamCalls.started.length === 2)
    expect(h.seamCalls.started[1]?.deliveryId).toBe('msg-group-1')
    expect(h.seamCalls.started[1]?.input.prompt).toBe('查一下构建状态')
    expect(h.seamCalls.started[1]?.input.asker).toMatchObject({
      role: 'member',
      place: { kind: 'group_message', id: 'group-1' }
    })

    // Ungrouped stranger in group is ignored (notice rate limited once).
    t.simulateInbound({
      msgid: 'msg-group-2',
      aibotid: h.botWid,
      chattype: 'group',
      chatid: 'group-not-allowed',
      from: { userid: 'stranger' },
      msgtype: 'text',
      text: { content: 'spam' }
    })
    await flushMicrotasks()
    expect(h.seamCalls.started).toHaveLength(2)
  })

  it('answers a pending WeCom prompt by numeric reply through seam.answer', async () => {
    const h = makeHarness()
    await h.service.attachBot({
      botWid: h.botWid,
      botId: h.botId,
      secret: 's',
      ownerUserId: 'u-owner'
    })
    await h.service.start()
    const t = h.fakeTransports[0]!
    t.simulateReady()
    expect(h.seamCalls.watchListener).not.toBeNull()

    const externalId = wecomConversationExternalId({
      botWid: h.botWid,
      chatId: 'u-owner',
      kind: 'dm'
    })
    h.seamCalls.watchListener!({
      kind: 'prompt',
      conversation: { source: 'wecom', externalId },
      worktreeId: 'w1',
      paneKey: 'p1',
      prompt: {
        kind: 'approval',
        promptId: 'pr-1',
        tool: 'bash',
        raisedBy: 'conversation',
        options: [
          { id: 'opt-allow', label: 'Allow once' },
          { id: 'opt-deny', label: 'Deny' }
        ]
      }
    })
    await flushMicrotasks()
    expect(
      t.sent.some((s) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: outbound frame was sent as a markdown body and asserted to carry markdown.content
        String((s.body.markdown as { content: string })?.content).includes('1. Allow once')
      )
    ).toBe(true)

    t.simulateInbound({
      msgid: 'm-answer-1',
      aibotid: h.botWid,
      chattype: 'single',
      from: { userid: 'u-owner' },
      msgtype: 'text',
      text: { content: '1' }
    })
    await waitFor(() => h.seamCalls.answers.length === 1)
    expect(h.seamCalls.answers[0]).toEqual({ promptId: 'pr-1', answer: { optionId: 'opt-allow' } })
    expect(h.seamCalls.started).toHaveLength(0)
  })
})

describe('wecomChatActions (find / post / attach)', () => {
  let tmpDir: string
  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'wecom-actions-test-'))
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (plaintext) => Buffer.from(plaintext),
      decryptString: (buf) => buf.toString()
    })
  })
  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  function setup() {
    const botWid = 'wid-act'
    const bot = makeTestBot({
      id: 'orca-b',
      name: 'Bot',
      wecomBots: [{ wecomBotId: botWid, botName: 'ActionBot', ownerWeComUserId: 'owner-u' }],
      members: [
        { id: 'allowed-m', name: 'Mia', source: 'wecom', workspaceId: botWid },
        { id: 'allowed-g', name: 'Group A', kind: 'group', source: 'wecom', workspaceId: botWid }
      ]
    })
    const sentPosts: string[] = []
    const sentFiles: string[] = []
    const host = {
      getCredential: async (id: string) =>
        id === botWid
          ? {
              botWid,
              botId: 'orca-b',
              secret: 's',
              ownerUserId: 'owner-u',
              installationId: 'inst-1',
              updatedAt: ''
            }
          : null,
      listBotStates: async () => [],
      listSeenGroupRefs: () => [
        {
          ref: wecomPlaceRef({ botWid, chatId: 'allowed-g', kind: 'group' }),
          label: 'Group A (WeCom group)',
          lastSeenAt: 1
        }
      ],
      postMarkdown: async (_externalId: string, text: string) => {
        sentPosts.push(text)
        return true
      },
      bridge: {
        sendFiles: async () => {
          sentFiles.push('sent')
          return { sent: 1 }
        }
      },
      diagnostics: async () => ({ connectionState: 'connected' })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial runtime/wakingTarget mock only supplying fields read by wecomChatActions.act
    const runtime = {
      parts: { bots: { wecomHost: host, getExternalConversationSeam: () => null } }
    } as unknown as Parameters<typeof wecomChatActions.act>[1]['runtime']
    return { bot, botWid, runtime, host, sentPosts, sentFiles }
  }

  it('find lists only owner, allowed members and groups; post enforces permissions and waking-target guard', async () => {
    const { bot, botWid, runtime, sentPosts } = setup()
    const find = await wecomChatActions.act(
      { verb: 'find', args: {} },
      { bot, runtime, wakingTarget: null, readIsFor: async () => ({ kind: 'owner' }) }
    )
    expect(find.ok).toBe(true)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test boundary value narrowed to the shape asserted by this test
    const matches = (find as { ok: true; result: { matches: { ref: string }[] } }).result.matches
    const refs = matches.map((m) => m.ref)
    expect(refs).toContain(wecomPlaceRef({ botWid, chatId: 'owner-u', kind: 'dm' }))
    expect(refs).toContain(wecomPlaceRef({ botWid, chatId: 'allowed-m', kind: 'dm' }))
    expect(refs).toContain(wecomPlaceRef({ botWid, chatId: 'allowed-g', kind: 'group' }))

    // Post to stranger is refused.
    const strangerRef = wecomPlaceRef({ botWid, chatId: 'stranger-x', kind: 'dm' })
    const denied = await wecomChatActions.act(
      { verb: 'post', ref: strangerRef, args: { text: 'hi' } },
      { bot, runtime, wakingTarget: null, readIsFor: async () => ({ kind: 'owner' }) }
    )
    expect(denied.ok).toBe(false)
    expect(sentPosts).toHaveLength(0)

    // Post to allowed member works.
    const okPost = await wecomChatActions.act(
      {
        verb: 'post',
        ref: wecomPlaceRef({ botWid, chatId: 'allowed-m', kind: 'dm' }),
        args: { text: 'hello Mia' }
      },
      { bot, runtime, wakingTarget: null, readIsFor: async () => ({ kind: 'owner' }) }
    )
    expect(okPost.ok).toBe(true)
    expect(sentPosts).toEqual(['hello Mia'])

    // Waking target refuses direct post.
    const ownerExt = wecomConversationExternalId({ botWid, chatId: 'owner-u', kind: 'dm' })
    const waking = await wecomChatActions.act(
      { verb: 'post', ref: 'owner', args: { text: 'hello owner' } },
      {
        bot,
        runtime,
        wakingTarget: {
          key: { source: 'wecom', externalId: ownerExt },
          turnId: 1,
          worktreeId: 'w1',
          place: 'owner'
        },
        readIsFor: async () => ({ kind: 'owner' })
      }
    )
    expect(waking).toMatchObject({ ok: false, refusal: 'use_reply' })
  })

  it('attach validates file path and sends media; unclaimed bot refuses post/attach', async () => {
    const { bot, botWid, runtime, host, sentFiles } = setup()
    const filePath = join(tmpDir, 'pic.png')
    writeFileSync(filePath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    const res = await wecomChatActions.act(
      {
        verb: 'attach',
        ref: wecomPlaceRef({ botWid, chatId: 'allowed-g', kind: 'group' }),
        args: { filePath }
      },
      { bot, runtime, wakingTarget: null, readIsFor: async () => ({ kind: 'owner' }) }
    )
    expect(res.ok).toBe(true)
    expect(sentFiles).toHaveLength(1)

    const unclaimedBot = { ...bot, wecomBots: [{ wecomBotId: botWid, botName: 'ActionBot' }] }
    const hostWithUnclaimed = {
      ...host,
      getCredential: async () => ({ botWid, botId: bot.id, secret: 's', updatedAt: '' })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial runtime/wakingTarget mock only supplying fields read by wecomChatActions.act
    const unclaimedRuntime = {
      parts: { bots: { wecomHost: hostWithUnclaimed, getExternalConversationSeam: () => null } }
    } as unknown as Parameters<typeof wecomChatActions.act>[1]['runtime']
    const denied = await wecomChatActions.act(
      { verb: 'post', ref: 'owner', args: { text: 'hi' } },
      {
        bot: unclaimedBot,
        runtime: unclaimedRuntime,
        wakingTarget: null,
        readIsFor: async () => ({ kind: 'owner' })
      }
    )
    expect(denied.ok).toBe(false)
    expect(sentFiles).toHaveLength(1)
  })

  it('chunkWeComMarkdown splits on paragraph boundaries and never splits UTF-8 characters', () => {
    const text = `${'字'.repeat(10_000)}\n\n${'abc '.repeat(4_000)}`
    const chunks = chunkWeComMarkdown(text)
    expect(chunks.length).toBeGreaterThan(2)
    for (const c of chunks) {
      expect(Buffer.byteLength(c, 'utf8')).toBeLessThanOrEqual(WECOM_MAX_CONTENT_BYTES)
    }
    expect(chunks.join('\n\n')).toContain('字')
  })
})
