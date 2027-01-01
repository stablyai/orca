import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import type { BotMember } from '#shared/bot-types'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { WeComCredentialStore, type WeComBotCredentialInput } from '../wecom-credential-store'
import { WeComHostService } from '../wecom-host-service'
import { WeComStateStore } from '../wecom-state-store'
import type {
  WeComTransport,
  WeComTransportCallbacks,
  WeComTransportOptions
} from '../wecom-transport'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

function xorBuffer(data: Buffer): Buffer {
  const out = Buffer.alloc(data.length)
  for (let i = 0; i < data.length; i += 1) {
    out[i] = data[i]! ^ 0x5a
  }
  return out
}

export type SentFrame = { chatid: string; chatType: 1 | 2; body: Record<string, unknown> }

export class HarnessTransport implements WeComTransport {
  state: WeComTransport['state'] = 'disconnected'
  connectCalls = 0
  disconnectCalls = 0
  sendAttempts = 0
  readonly sent: SentFrame[] = []
  readonly uploads: { type: string; filename: string; size: number }[] = []
  readonly downloads: {
    url: string
    aesKey: string
    opts?: { signal?: AbortSignal; maxBytes?: number }
  }[] = []
  failSend: ((body: Record<string, unknown>, callIndex: number) => unknown) | null = null
  failUpload: (() => unknown) | null = null
  downloadData: Buffer | ((url: string) => Buffer) | null = null

  constructor(
    readonly options: WeComTransportOptions,
    readonly callbacks: WeComTransportCallbacks,
    private readonly autoReady: () => boolean
  ) {}

  connect(): void {
    this.connectCalls += 1
    this.state = 'connected'
    if (this.autoReady()) {
      this.callbacks.onStateChange('connected')
      this.callbacks.onReady()
    }
  }

  disconnect(): void {
    this.disconnectCalls += 1
    this.state = 'disconnected'
  }

  reconnectNow(): void {
    this.state = 'connected'
    if (this.autoReady()) {
      this.callbacks.onReady()
    }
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
    this.sendAttempts += 1
    const err = this.failSend?.(body, this.sent.length)
    if (err) {
      throw err
    }
    this.sent.push({ chatid, chatType, body })
  }

  async uploadMedia(data: Buffer, type: 'image' | 'file', filename: string): Promise<string> {
    if (this.failUpload) {
      throw this.failUpload()
    }
    this.uploads.push({ type, filename, size: data.length })
    return `media_${this.uploads.length}`
  }

  async downloadFile(
    url: string,
    aesKey: string,
    opts?: { signal?: AbortSignal; maxBytes?: number }
  ): Promise<Buffer> {
    this.downloads.push({ url, aesKey, ...(opts ? { opts } : {}) })
    opts?.signal?.throwIfAborted()
    const data =
      typeof this.downloadData === 'function' ? this.downloadData(url) : this.downloadData
    if (!data) {
      throw new Error('no download data')
    }
    return data
  }
}

export type FakeSeamCalls = {
  started: { deliveryId: string; input: Record<string, unknown> }[]
  sent: { deliveryId: string; message: Record<string, unknown> }[]
  answers: { promptId: string; answer: unknown; meta?: Record<string, unknown> }[]
  promptShown: string[]
  watchListener: ((event: unknown) => void) | null
}

export function createFakeSeam() {
  const calls: FakeSeamCalls = {
    started: [],
    sent: [],
    answers: [],
    promptShown: [],
    watchListener: null
  }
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
    answer: async (
      _host: unknown,
      _key: unknown,
      promptId: string,
      answer: unknown,
      meta?: Record<string, unknown>
    ) => {
      calls.answers.push({ promptId, answer, ...(meta ? { meta } : {}) })
      return { outcome: 'accepted' as const }
    },
    promptShown: (_key: unknown, promptId: string) => {
      calls.promptShown.push(promptId)
    },
    watch: (_host: unknown, listener: (event: unknown) => void) => {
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

export function owedRow(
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
      filledAt: Date.now()
    }
  }
}

export type FakeJournalHandle = {
  journal: never
  rows: JournalConnectorReplyRow[]
  sentKeys: { account: string; deliveryId: string }[]
  discarded: string[]
  enqueued: JournalConnectorReplyRow[]
}

export function createFakeJournal(initial: JournalConnectorReplyRow[] = []): FakeJournalHandle {
  const rows = [...initial]
  const sentKeys: { account: string; deliveryId: string }[] = []
  const discarded: string[] = []
  const enqueued: JournalConnectorReplyRow[] = []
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
    },
    enqueueFilled: async (row: JournalConnectorReplyRow) => {
      enqueued.push(row)
      return true
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock/stub implementing only the interface members exercised by this test
  return { journal: journal as never, rows, sentKeys, discarded, enqueued }
}

export async function waitForCondition(
  condition: () => boolean,
  timeoutMs = 15_000
): Promise<void> {
  await vi.waitFor(() => expect(condition()).toBe(true), { timeout: timeoutMs, interval: 10 })
}

type MakeBot = ReturnType<typeof makeTestBot>

export type HarnessOptions = {
  botId?: string
  botWid?: string
  seedLinks?: { wecomBotId: string; botName?: string; ownerWeComUserId?: string }[]
  members?: BotMember[]
  autoReady?: () => boolean
  transportHook?: (t: HarnessTransport) => void
  connectTimeoutMs?: number
  retryBaseMs?: number
  now?: () => number
  journal?: ReturnType<typeof createFakeJournal>
  configureStore?: (store: WeComCredentialStore) => void
  botExtras?: Partial<MakeBot>
}

export function setupWeComTestLifecycle() {
  const dirs: string[] = []
  const cleanups: (() => Promise<void> | void)[] = []
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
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
    const dir = mkdtempSync(join(tmpdir(), 'wecom-test-'))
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
      await Promise.resolve(cleanup()).catch(() => undefined)
    }
    setAgentSessionAttachmentStore(null)
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  const tempDir = (prefix = 'wecom-extra-'): string => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    dirs.push(dir)
    return dir
  }

  const makeHarness = (opts: HarnessOptions = {}) => {
    const dir = tempDir('wecom-host-')
    const botId = opts.botId ?? 'orca-bot-1'
    const botWid = opts.botWid ?? 'ww_bot_001'
    const bot = makeTestBot({
      id: botId,
      name: 'Reviewer',
      agent: 'claude',
      wecomBots: opts.seedLinks ?? [{ wecomBotId: botWid, botName: 'WeComBot' }],
      members: opts.members ?? [],
      ...opts.botExtras
    })
    const bots = [bot]
    const store = new WeComCredentialStore(join(dir, 'wecom', 'bots.enc'))
    opts.configureStore?.(store)
    const stateStore = new WeComStateStore(join(dir, 'wecom', 'state.json'))
    const transports: HarnessTransport[] = []
    let autoReady = opts.autoReady ?? (() => true)
    const factory = (o: WeComTransportOptions, cb: WeComTransportCallbacks): WeComTransport => {
      const t = new HarnessTransport(o, cb, () => autoReady())
      opts.transportHook?.(t)
      transports.push(t)
      return t
    }
    const { seam, calls: seamCalls } = createFakeSeam()
    const journal = opts.journal ?? createFakeJournal()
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
        ...(opts.now ? { now: opts.now } : {}),
        onOwnerPaired: async (bId, bWid, ownerUserId) => {
          pairedEvents.push({ botId: bId, botWid: bWid, ownerUserId })
        }
      },
      {
        stateStore,
        connectTimeoutMs: opts.connectTimeoutMs ?? 150,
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
      transports,
      seam,
      seamCalls,
      journal,
      pairedEvents,
      setAutoReady: (fn: () => boolean) => {
        autoReady = fn
      }
    }
  }

  return {
    tempDir,
    makeHarness,
    trackCleanup: (fn: () => Promise<void> | void) => cleanups.push(fn)
  }
}

export const credentialInput = (
  overrides: Partial<WeComBotCredentialInput> & Pick<WeComBotCredentialInput, 'botWid' | 'botId'>
): WeComBotCredentialInput => ({
  secret: 'secret-default',
  ...overrides
})
