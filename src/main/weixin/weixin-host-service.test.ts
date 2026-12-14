import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeWeixinServer } from './__tests__/fake-weixin-server'
import type { WeixinMessage } from './weixin-api-types'
import { WeixinCredentialStore } from './weixin-credential-store'
import { WeixinHostService } from './weixin-host-service'
import { weixinReplyAccount } from './weixin-reply-drain'
import { WeixinStateStore } from './weixin-state-store'

const NOW = 1_700_000_000_000
const TOKEN = 'fake-ilink-bot-token-0123456789'

type Harness = {
  fake: FakeWeixinServer
  baseUrl: string
  dir: string
  bot: Bot
  credentialStore: WeixinCredentialStore
  stateStorePath: string
  seam: ExternalConversationSeam
  owed: JournalConnectorReplyRow[]
  acked: string[]
  starts: { externalId: string; deliveryId: string }[]
  sentProblems: string[]
  makeHost: () => WeixinHostService
}

const dummyHost = (): ExternalConversationHost => ({})

function makeBot(): Bot {
  return BotSchema.parse({
    id: 'bot-scout',
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'ws-scout',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    createdAt: NOW,
    updatedAt: NOW
  })
}

function ownerMessage(patch: Partial<WeixinMessage> = {}): WeixinMessage {
  return {
    message_id: 501,
    from_user_id: 'wxid_owner',
    message_type: 1,
    context_token: 'ctx-1',
    item_list: [{ type: 1, text_item: { text: 'summarise the branch' } }],
    ...patch
  }
}

describe('WeixinHostService', () => {
  const cleanups: (() => void | Promise<void>)[] = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!()
    }
  })

  async function harness(options?: {
    ownerUserId?: string
    startShouldThrow?: boolean[]
  }): Promise<Harness> {
    const fake = new FakeWeixinServer()
    const baseUrl = await fake.start()
    cleanups.push(() => fake.close())
    const dir = mkdtempSync(join(tmpdir(), 'weixin-host-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const credentialStore = new WeixinCredentialStore(join(dir, 'accounts.enc'))
    const stateStorePath = join(dir, 'state.json')
    const owed: JournalConnectorReplyRow[] = []
    const acked: string[] = []
    const starts: { externalId: string; deliveryId: string; prompt: string }[] = []
    const sentProblems: string[] = []
    let knownDelivery = false
    const journal: ConnectorReplyJournal = {
      read: async () => [],
      fillOutcomes: async () => false,
      readOwed: async () => [...owed],
      sent: async (keys) => {
        for (const key of keys) {
          acked.push(key.deliveryId)
          const index = owed.findIndex((entry) => entry.deliveryId === key.deliveryId)
          if (index !== -1) {
            owed.splice(index, 1)
          }
        }
      }
    }
    const shouldThrow = [...(options?.startShouldThrow ?? [])]
    const linked = new Set<string>()
    const seamStub = {
      receipts: { known: () => knownDelivery },
      watch: () => () => undefined,
      linkedChat: (key: { externalId: string }) =>
        linked.has(key.externalId) ? { sessionId: 's-1', worktreeId: 'ws-scout' } : null,
      send: async (
        _h: unknown,
        key: { externalId: string },
        _id: string,
        input: { prompt: string }
      ) => {
        starts.push({ externalId: key.externalId, deliveryId: _id, prompt: input.prompt })
        return { outcome: 'accepted' as const }
      },
      start: async (
        _h: unknown,
        key: { externalId: string },
        deliveryId: string,
        input: { prompt: string }
      ) => {
        if (shouldThrow.shift()) {
          throw new Error('seam start failed')
        }
        linked.add(key.externalId)
        starts.push({ externalId: key.externalId, deliveryId, prompt: input.prompt })
        knownDelivery = true
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the members the bridge calls are faked
    const seam = seamStub as unknown as ExternalConversationSeam
    const bot = makeBot()
    const host = () =>
      new WeixinHostService({
        userDataPath: dir,
        getBots: () => [bot],
        seam: () => seam,
        host: dummyHost,
        replyJournal: () => journal,
        credentialStore,
        stateStore: new WeixinStateStore(stateStorePath, { persistDebounceMs: 0 }),
        apiBaseUrl: baseUrl,
        allowLoopbackBase: true,
        now: () => NOW,
        updateBot: async (id, updater) => {
          if (id === bot.id) {
            Object.assign(bot, updater(bot))
          }
        }
      })
    const seedOwner = options?.ownerUserId ?? 'wxid_owner'
    await credentialStore.saveAccount({
      ilinkBotId: 'ilink-1',
      botToken: TOKEN,
      baseUrl: 'https://ilinkai.weixin.qq.com',
      botId: 'bot-scout',
      ...(seedOwner ? { ownerUserId: seedOwner } : {}),
      scanUserId: 'wxid_scan_hint'
    })
    return {
      fake,
      baseUrl,
      dir,
      bot,
      credentialStore,
      stateStorePath,
      seam,
      owed,
      acked,
      starts,
      sentProblems,
      makeHost: host
    }
  }

  const waitFor = (check: () => boolean): Promise<void> =>
    vi.waitFor(
      () => {
        if (!check()) {
          throw new Error('host did not reach that state')
        }
      },
      // The poller's own backoff between a failed batch and its retry is a second.
      { timeout: 8_000 }
    )

  it('wakes the bot once for an owner DM, answers in place, and never replays after a restart', async () => {
    const h = await harness()
    const host = h.makeHost()
    try {
      h.fake.queueUpdates([ownerMessage()], 'cursor-1')
      await host.start()
      await waitFor(() => h.starts.length === 1)
      expect(h.starts[0]!.externalId).toBe('weixin:ilink-1:wxid_owner')
      expect(h.starts[0]!.deliveryId).toBe('wx:ilink-1:m:501')
      await waitFor(() =>
        h.fake.recordedCalls().some((call) => call.path.endsWith('getupdates') && call.body)
      )
      // The answer goes back into the same conversation context.
      h.owed.push({
        account: weixinReplyAccount('ilink-1'),
        deliveryId: 'd-1',
        conversation: { source: 'weixin', externalId: 'weixin:ilink-1:wxid_owner' },
        sessionId: 's-1',
        epoch: 'e-1',
        messageId: 'm-1',
        queued: false,
        fill: {
          answerDeliveryId: 'ans-1',
          outcome: 'answered',
          prose: 'It is green.',
          filledAt: NOW
        }
      })
      host.repliesFilled()
      await waitFor(() => h.acked.length === 1)
      const [sent] = h.fake.sentMessages()
      expect(sent).toMatchObject({
        toUserId: 'wxid_owner',
        text: 'It is green.',
        contextToken: 'ctx-1'
      })
      expect(sent?.clientId).toMatch(/^orca-/)
    } finally {
      host.stop()
    }

    // Same machine, new process: the cursor is kept and the replayed batch is not handled twice.
    h.fake.queueUpdates([ownerMessage()], 'cursor-1')
    const restarted = h.makeHost()
    try {
      await restarted.start()
      await waitFor(() => h.fake.cursorsReceived().some((cursor) => cursor === 'cursor-1'))
      // ast-grep-ignore: test-no-real-time-wait -- proving a replayed batch woke nothing needs a quiet window
      await new Promise((resolve) => setTimeout(resolve, 80))
      expect(h.starts).toHaveLength(1)
    } finally {
      restarted.stop()
    }
  })

  it('retries a batch whose handling failed, then wakes the bot exactly once', async () => {
    const h = await harness({ startShouldThrow: [true] })
    const host = h.makeHost()
    try {
      h.fake.queueUpdates([ownerMessage()], 'cursor-1')
      await host.start()
      await waitFor(() => h.starts.length === 1)
      expect(h.starts).toHaveLength(1)
      const polls = h.fake.cursorsReceived().filter((cursor) => cursor === '')
      expect(polls.length).toBeGreaterThanOrEqual(2)
    } finally {
      host.stop()
    }
  })

  it('keeps an unconfirmed sender from waking the bot and waits for a local confirmation', async () => {
    const h = await harness({ ownerUserId: '' })
    const host = h.makeHost()
    try {
      h.fake.queueUpdates([ownerMessage()], 'cursor-1')
      await host.start()
      await waitFor(() => host.listStatuses()[0]?.pendingOwnerUserId === 'wxid_owner')
      // ast-grep-ignore: test-no-real-time-wait -- proving an unconfirmed sender never wakes the bot
      await new Promise((resolve) => setTimeout(resolve, 60))
      expect(h.starts).toEqual([])
      const confirmed = await host.confirmOwner('ilink-1', 'wxid_owner', 'Maya')
      expect(confirmed?.ownerUserId).toBe('wxid_owner')
      expect(host.listStatuses()[0]?.pendingOwnerUserId).toBeUndefined()
    } finally {
      host.stop()
    }
  })

  it('drops the conversation and its queued answer when the account is disconnected', async () => {
    const h = await harness()
    const host = h.makeHost()
    try {
      h.fake.queueUpdates([ownerMessage()], 'cursor-1')
      await host.start()
      await waitFor(() => h.starts.length === 1)
      await host.detachAccount('ilink-1')
      expect(host.listStatuses()).toEqual([])
      const store = new WeixinStateStore(h.stateStorePath)
      await store.load()
      expect(store.getCursor('ilink-1')).toBe('')
      expect(store.getReplyBinding('ilink-1', 'weixin:ilink-1:wxid_owner')).toBeNull()
      h.owed.push({
        account: weixinReplyAccount('ilink-1'),
        deliveryId: 'd-old',
        conversation: { source: 'weixin', externalId: 'weixin:ilink-1:wxid_owner' },
        sessionId: 's-1',
        epoch: 'e-1',
        messageId: 'm-1',
        queued: false,
        fill: { answerDeliveryId: 'ans-old', outcome: 'answered', prose: 'stale', filledAt: NOW }
      })
      host.repliesFilled()
      // ast-grep-ignore: test-no-real-time-wait -- proving a disconnect silences a queued answer
      await new Promise((resolve) => setTimeout(resolve, 60))
      expect(h.fake.sentMessages()).toEqual([])
    } finally {
      host.stop()
    }
  })

  it('reports the re-scan states and refuses a scan while the connector is off', async () => {
    const h = await harness()
    const host = h.makeHost()
    try {
      await host.start()
      const off = new WeixinHostService({
        userDataPath: h.dir,
        getBots: () => [h.bot],
        seam: () => h.seam,
        host: dummyHost,
        isEnabled: () => false,
        apiBaseUrl: h.baseUrl,
        allowLoopbackBase: true
      })
      const refused = await off.startLogin('bot-scout')
      expect(refused).toEqual({ state: 'failed', reason: 'weixin_off' })

      h.fake.queueQrStatus({ status: 'scaned' })
      const started = await host.startLogin('bot-scout')
      expect(started.state).toBe('waiting')
      expect(started.qrContent).toContain('liteapp.weixin.qq.com')
      await waitFor(() => host.loginStatus().state === 'scanned')
      host.cancelLogin()
      expect(host.loginStatus().state).toBe('cancelled')
    } finally {
      host.stop()
    }
  })
})
