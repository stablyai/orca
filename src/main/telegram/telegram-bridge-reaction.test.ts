import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge, telegramReplyAccount } from './telegram-bridge'
import type { TelegramBotCredential } from './telegram-credential-store'
import { TelegramRecentContext } from './telegram-recent-context'
import { TelegramRouter } from './telegram-router'
import { TelegramStateStore } from './telegram-state-store'

const BOT_ID = '100001001'
const FAKE_TOKEN = [BOT_ID, `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const FIXED_NOW_MS = 1_700_000_100_000
const EXT_ID = `telegram:${BOT_ID}:500001:dm`

const CRED: TelegramBotCredential = {
  telegramBotId: BOT_ID,
  botToken: FAKE_TOKEN,
  botUsername: 'scout_a8f29c10fe_bot',
  botName: 'Scout',
  botId: 'bot-scout',
  ownerUserId: '500001',
  ownerName: 'Maya Lin',
  ownerUsername: 'mayalin',
  updatedAt: '2026-12-09T00:00:00.000Z'
}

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
    telegramMirror: true,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000
  })
}

describe('Telegram acknowledgement reaction lifecycle', () => {
  const dirs: string[] = []
  const servers: FakeTelegramServer[] = []

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    while (servers.length > 0) {
      await servers.pop()!.close()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function createHarness() {
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const baseUrl = await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: Number(BOT_ID),
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c10fe_bot'
    })
    const dir = mkdtempSync(join(tmpdir(), 'telegram-bridge-reaction-'))
    dirs.push(dir)
    const stateStore = new TelegramStateStore(join(dir, 'state.json'))
    const client = new TelegramBotApiClient({ token: FAKE_TOKEN, apiBaseUrl: baseUrl })
    const bot = makeBot()
    const router = new TelegramRouter({
      stateStore,
      recentContext: new TelegramRecentContext(),
      getBot: () => bot,
      now: () => FIXED_NOW_MS
    })
    return { fake, stateStore, client, bot, router }
  }

  it('keeps 👀 across state-only end and transient failure, then clears it after delivery, failure, refusal, and unlink', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { fake, stateStore, client, bot, router } = await createHarness()
    let watchListener: ((e: ConversationEvent | ConversationSnapshot) => void) | null = null
    let nextStart: { outcome: 'accepted' } | { outcome: 'refused'; reason: 'chat_gone' } | Error = {
      outcome: 'accepted'
    }
    const owedRows: JournalConnectorReplyRow[] = []
    const sentRows: { account: string; deliveryId: string }[] = []
    const journal: ConnectorReplyJournal = {
      read: async () => [...owedRows],
      fillOutcomes: async () => false,
      readOwed: async () => [...owedRows],
      sent: async (rows) => {
        sentRows.push(...rows)
        for (const r of rows) {
          const idx = owedRows.findIndex((o) => o.deliveryId === r.deliveryId)
          if (idx !== -1) {
            owedRows.splice(idx, 1)
          }
        }
      }
    }
    const seamStub: Pick<ExternalConversationSeam, 'watch' | 'send' | 'start' | 'linkedChat'> & {
      receipts: { known: () => boolean }
    } = {
      receipts: { known: () => false },
      watch: (_h, cb) => {
        watchListener = cb
        return () => {
          watchListener = null
        }
      },
      linkedChat: () => null,
      send: async () => ({ outcome: 'accepted' as const }),
      start: async (_h, key) => {
        const res = nextStart
        nextStart = { outcome: 'accepted' }
        if (res instanceof Error) {
          throw res
        }
        return { conversation: key, initial: res }
      }
    }
    const makeBridge = () =>
      new TelegramBridge({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double for reaction lifecycle test
        seam: () => seamStub as unknown as ExternalConversationSeam,
        host: () => ({}),
        stateStore,
        getClient: (id) => (id === BOT_ID ? client : null),
        listConnectedBotIds: () => [BOT_ID],
        getBotForTelegramId: () => bot,
        replyJournal: () => journal,
        now: () => FIXED_NOW_MS
      })

    const reactionClearsFor = (messageId: number) =>
      fake.recordedCalls.filter(
        (c) =>
          c.method === 'setMessageReaction' &&
          c.body.message_id === messageId &&
          Array.isArray(c.body.reaction) &&
          c.body.reaction.length === 0
      )

    const sendDm = async (
      bridge: TelegramBridge,
      updateId: number,
      messageId: number,
      text: string
    ) => {
      const routed = await router.routeUpdate(CRED, {
        update_id: updateId,
        message: {
          message_id: messageId,
          chat: { id: 500001, type: 'private' },
          from: { id: 500001, is_bot: false, first_name: 'Maya', last_name: 'Lin' },
          date: Math.floor(FIXED_NOW_MS / 1000),
          text
        }
      })
      if (routed.kind === 'message') {
        await bridge.dispatchInbound(routed)
      }
    }

    const bridge = makeBridge()
    // 1. State-only turn-ended and transient 502 delivery failure must NOT clear 👀.
    await sendDm(bridge, 1, 20, 'deploy check')
    await vi.waitFor(() =>
      expect(
        fake.recordedCalls.some(
          (c) =>
            c.method === 'setMessageReaction' &&
            c.body.message_id === 20 &&
            JSON.stringify(c.body.reaction).includes('👀')
        )
      ).toBe(true)
    )
    watchListener!({
      kind: 'turn-ended',
      conversation: { source: 'telegram', externalId: EXT_ID },
      worktreeId: 'ws-scout',
      paneKey: 'pane-1',
      origin: 'delivery',
      turnId: 1,
      stopReason: 'success',
      at: FIXED_NOW_MS,
      stateOnly: true
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(reactionClearsFor(20)).toHaveLength(0)

    owedRows.push({
      account: telegramReplyAccount(BOT_ID),
      deliveryId: `tg:${BOT_ID}:500001:20`,
      conversation: { source: 'telegram', externalId: EXT_ID },
      sessionId: 's-1',
      epoch: 'e-1',
      messageId: 'm-20',
      queued: false,
      fill: {
        answerDeliveryId: 'ans-20',
        outcome: 'answered',
        prose: 'Deploy is healthy.',
        tookMs: 1_500,
        filledAt: FIXED_NOW_MS
      }
    })
    fake.injectNextError(FAKE_TOKEN, 'sendMessage', {
      status: 502,
      errorCode: 502,
      description: 'Bad Gateway'
    })
    await bridge.drainReplies(BOT_ID)
    expect(reactionClearsFor(20)).toHaveLength(0)

    await sendDm(bridge, 2, 21, 'second check')
    owedRows.length = 0

    // 2. Refused delivery and dispatch failure clear 👀 immediately.
    nextStart = { outcome: 'refused', reason: 'chat_gone' }
    await sendDm(bridge, 3, 22, 'refused')
    expect(reactionClearsFor(22)).toHaveLength(1)

    nextStart = new Error('dispatch_failed')
    await expect(sendDm(bridge, 4, 23, 'explode')).rejects.toThrow('dispatch_failed')
    expect(reactionClearsFor(23)).toHaveLength(1)

    // 3. Unlinked conversation clears remaining pending 👀 reactions.
    watchListener!({
      kind: 'unlinked',
      conversation: { source: 'telegram', externalId: EXT_ID },
      worktreeId: 'ws-scout',
      paneKey: 'pane-1'
    })
    await vi.waitFor(() => {
      expect(reactionClearsFor(20)).toHaveLength(1)
      expect(reactionClearsFor(21)).toHaveLength(1)
    })
    bridge.stopWatching()

    // 4. Normal delivery clears 👀 strictly AFTER sendMessage.
    const bridge2 = makeBridge()
    await sendDm(bridge2, 5, 24, 'deliver ok')
    owedRows.push({
      account: telegramReplyAccount(BOT_ID),
      deliveryId: `tg:${BOT_ID}:500001:24`,
      conversation: { source: 'telegram', externalId: EXT_ID },
      sessionId: 's-2',
      epoch: 'e-1',
      messageId: 'm-24',
      queued: false,
      fill: {
        answerDeliveryId: 'ans-24',
        outcome: 'answered',
        prose: 'Ready to ship.',
        tookMs: 1_000,
        filledAt: FIXED_NOW_MS
      }
    })
    await bridge2.drainReplies(BOT_ID)
    const sendIdx = fake.recordedCalls.findIndex(
      (c) => c.method === 'sendMessage' && String(c.body.text ?? '').includes('Ready to ship.')
    )
    const clearIdx = fake.recordedCalls.findIndex(
      (c) =>
        c.method === 'setMessageReaction' &&
        c.body.message_id === 24 &&
        Array.isArray(c.body.reaction) &&
        c.body.reaction.length === 0
    )
    expect(sendIdx).toBeGreaterThan(-1)
    expect(clearIdx).toBeGreaterThan(sendIdx)

    // 5. Turn failure with reaction-clear error swallows and logs once without blocking ack.
    warn.mockClear()
    await sendDm(bridge2, 6, 25, 'clear fails')
    await vi.waitFor(() =>
      expect(
        fake.recordedCalls.some(
          (c) =>
            c.method === 'setMessageReaction' &&
            c.body.message_id === 25 &&
            JSON.stringify(c.body.reaction).includes('👀')
        )
      ).toBe(true)
    )
    fake.injectNextError(FAKE_TOKEN, 'setMessageReaction', {
      status: 400,
      errorCode: 400,
      description: 'Bad Request: message to react not found'
    })
    owedRows.push({
      account: telegramReplyAccount(BOT_ID),
      deliveryId: `tg:${BOT_ID}:500001:25`,
      conversation: { source: 'telegram', externalId: EXT_ID },
      sessionId: 's-2',
      epoch: 'e-1',
      messageId: 'm-25',
      queued: false,
      fill: {
        answerDeliveryId: 'ans-25',
        outcome: 'failed',
        filledAt: FIXED_NOW_MS
      }
    })
    await bridge2.drainReplies(BOT_ID)
    expect(sentRows.some((r) => r.deliveryId === `tg:${BOT_ID}:500001:25`)).toBe(true)
    const clearWarns = warn.mock.calls.filter(
      (call) => typeof call[0] === 'string' && call[0].includes('failed to clear acknowledgement')
    )
    expect(clearWarns).toHaveLength(1)
    bridge2.stopWatching()
  })

  it('closes typing and Working on it on a state-only turn end while keeping 👀 until reply delivery', async () => {
    const { fake, stateStore, client, bot, router } = await createHarness()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    let watchListener: ((e: ConversationEvent | ConversationSnapshot) => void) | null = null
    const owedRows: JournalConnectorReplyRow[] = []
    const journal: ConnectorReplyJournal = {
      read: async () => [...owedRows],
      fillOutcomes: async () => false,
      readOwed: async () => [...owedRows],
      sent: async () => {
        owedRows.length = 0
      }
    }
    const seamStub: Pick<ExternalConversationSeam, 'watch' | 'send' | 'start' | 'linkedChat'> & {
      receipts: { known: () => boolean }
    } = {
      receipts: { known: () => false },
      watch: (_h, cb) => {
        watchListener = cb
        return () => {
          watchListener = null
        }
      },
      linkedChat: () => null,
      send: async () => ({ outcome: 'accepted' as const }),
      start: async (_h, key) => ({ conversation: key, initial: { outcome: 'accepted' as const } })
    }
    const bridge = new TelegramBridge({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double
      seam: () => seamStub as unknown as ExternalConversationSeam,
      host: () => ({}),
      stateStore,
      getClient: (id) => (id === BOT_ID ? client : null),
      listConnectedBotIds: () => [BOT_ID],
      getBotForTelegramId: () => bot,
      replyJournal: () => journal,
      now: () => FIXED_NOW_MS
    })

    const routed = await router.routeUpdate(CRED, {
      update_id: 101,
      message: {
        message_id: 40,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya', last_name: 'Lin' },
        date: Math.floor(FIXED_NOW_MS / 1000),
        text: 'state-only check'
      }
    })
    if (routed.kind === 'message') {
      await bridge.dispatchInbound(routed)
    }
    const clearCalls = () =>
      fake.recordedCalls.filter(
        (c) =>
          c.method === 'setMessageReaction' &&
          c.body.message_id === 40 &&
          Array.isArray(c.body.reaction) &&
          c.body.reaction.length === 0
      )

    watchListener!({
      kind: 'turn-ended',
      conversation: { source: 'telegram', externalId: EXT_ID },
      worktreeId: 'ws-scout',
      paneKey: 'pane-1',
      origin: 'delivery',
      turnId: 1,
      stopReason: 'success',
      at: FIXED_NOW_MS,
      stateOnly: true
    })
    await vi.waitFor(() =>
      expect(fake.recordedCalls.some((c) => c.method === 'deleteMessage')).toBe(true)
    )
    const typingCountAfterEnd = fake.recordedCalls.filter(
      (c) => c.method === 'sendChatAction'
    ).length
    await vi.advanceTimersByTimeAsync(15_000)
    expect(fake.recordedCalls.filter((c) => c.method === 'sendChatAction')).toHaveLength(
      typingCountAfterEnd
    )
    expect(clearCalls()).toHaveLength(0)

    owedRows.push({
      account: telegramReplyAccount(BOT_ID),
      deliveryId: `tg:${BOT_ID}:500001:40`,
      conversation: { source: 'telegram', externalId: EXT_ID },
      sessionId: 's-40',
      epoch: 'e-1',
      messageId: 'm-40',
      queued: false,
      fill: {
        answerDeliveryId: 'ans-40',
        outcome: 'answered',
        prose: 'Delivered after state-only end.',
        tookMs: 2_000,
        filledAt: FIXED_NOW_MS
      }
    })
    await bridge.drainReplies(BOT_ID)
    expect(clearCalls()).toHaveLength(1)
    bridge.stopWatching()
  })

  it('clears 👀 after delivery on a turn longer than the 10-minute slot lifetime', async () => {
    const { fake, stateStore, client, bot, router } = await createHarness()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    let nowMs = FIXED_NOW_MS
    const owedRows: JournalConnectorReplyRow[] = []
    const journal: ConnectorReplyJournal = {
      read: async () => [...owedRows],
      fillOutcomes: async () => false,
      readOwed: async () => [...owedRows],
      sent: async () => {
        owedRows.length = 0
      }
    }
    const seamStub: Pick<ExternalConversationSeam, 'watch' | 'send' | 'start' | 'linkedChat'> & {
      receipts: { known: () => boolean }
    } = {
      receipts: { known: () => false },
      watch: () => () => undefined,
      linkedChat: () => null,
      send: async () => ({ outcome: 'accepted' as const }),
      start: async (_h, key) => ({ conversation: key, initial: { outcome: 'accepted' as const } })
    }
    const bridge = new TelegramBridge({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double
      seam: () => seamStub as unknown as ExternalConversationSeam,
      host: () => ({}),
      stateStore,
      getClient: (id) => (id === BOT_ID ? client : null),
      listConnectedBotIds: () => [BOT_ID],
      getBotForTelegramId: () => bot,
      replyJournal: () => journal,
      now: () => nowMs
    })

    const routed = await router.routeUpdate(CRED, {
      update_id: 102,
      message: {
        message_id: 41,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya', last_name: 'Lin' },
        date: Math.floor(FIXED_NOW_MS / 1000),
        text: 'long running build'
      }
    })
    if (routed.kind === 'message') {
      await bridge.dispatchInbound(routed)
    }
    const clearCalls = () =>
      fake.recordedCalls.filter(
        (c) =>
          c.method === 'setMessageReaction' &&
          c.body.message_id === 41 &&
          Array.isArray(c.body.reaction) &&
          c.body.reaction.length === 0
      )

    // Advance past the 10-minute slot TTL: status card is deleted, 👀 stays until reply delivery.
    nowMs += 11 * 60_000
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.waitFor(() =>
      expect(fake.recordedCalls.some((c) => c.method === 'deleteMessage')).toBe(true)
    )
    expect(clearCalls()).toHaveLength(0)

    owedRows.push({
      account: telegramReplyAccount(BOT_ID),
      deliveryId: `tg:${BOT_ID}:500001:41`,
      conversation: { source: 'telegram', externalId: EXT_ID },
      sessionId: 's-41',
      epoch: 'e-1',
      messageId: 'm-41',
      queued: false,
      fill: {
        answerDeliveryId: 'ans-41',
        outcome: 'answered',
        prose: 'Long build finished.',
        tookMs: 11 * 60_000,
        filledAt: nowMs
      }
    })
    await bridge.drainReplies(BOT_ID)
    expect(
      fake.recordedCalls.some(
        (c) =>
          c.method === 'sendMessage' && String(c.body.text ?? '').includes('Long build finished.')
      )
    ).toBe(true)
    expect(clearCalls()).toHaveLength(1)
    bridge.stopWatching()
  })

  it('clears 👀 after no-journal fallback delivery even when the 10-minute status slot already expired', async () => {
    const { fake, stateStore, client, bot, router } = await createHarness()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    let nowMs = FIXED_NOW_MS
    let watchListener: ((e: ConversationEvent | ConversationSnapshot) => void) | null = null
    const seamStub: Pick<ExternalConversationSeam, 'watch' | 'send' | 'start' | 'linkedChat'> & {
      receipts: { known: () => boolean }
    } = {
      receipts: { known: () => false },
      watch: (_h, cb) => {
        watchListener = cb
        return () => {
          watchListener = null
        }
      },
      linkedChat: () => null,
      send: async () => ({ outcome: 'accepted' as const }),
      start: async (_h, key) => ({ conversation: key, initial: { outcome: 'accepted' as const } })
    }
    const bridge = new TelegramBridge({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double
      seam: () => seamStub as unknown as ExternalConversationSeam,
      host: () => ({}),
      stateStore,
      getClient: (id) => (id === BOT_ID ? client : null),
      listConnectedBotIds: () => [BOT_ID],
      getBotForTelegramId: () => bot,
      now: () => nowMs
    })

    const routed = await router.routeUpdate(CRED, {
      update_id: 103,
      message: {
        message_id: 42,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya', last_name: 'Lin' },
        date: Math.floor(FIXED_NOW_MS / 1000),
        text: 'long fallback turn'
      }
    })
    if (routed.kind === 'message') {
      await bridge.dispatchInbound(routed)
    }
    const clearCalls = () =>
      fake.recordedCalls.filter(
        (c) =>
          c.method === 'setMessageReaction' &&
          c.body.message_id === 42 &&
          Array.isArray(c.body.reaction) &&
          c.body.reaction.length === 0
      )

    // Let the 10-minute status slot expire before the turn finishes.
    nowMs += 11 * 60_000
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.waitFor(() =>
      expect(fake.recordedCalls.some((c) => c.method === 'deleteMessage')).toBe(true)
    )
    expect(clearCalls()).toHaveLength(0)

    watchListener!({
      kind: 'turn-ended',
      conversation: { source: 'telegram', externalId: EXT_ID },
      worktreeId: 'ws-scout',
      paneKey: 'pane-1',
      origin: 'delivery',
      turnId: 1,
      stopReason: 'success',
      lastAssistantMessage: 'Fallback answer after 11 minutes.',
      at: nowMs
    })
    await vi.waitFor(() => expect(clearCalls()).toHaveLength(1))
    const sendIdx = fake.recordedCalls.findIndex(
      (c) =>
        c.method === 'sendMessage' &&
        String(c.body.text ?? '').includes('Fallback answer after 11 minutes.')
    )
    const clearIdx = fake.recordedCalls.findIndex(
      (c) =>
        c.method === 'setMessageReaction' &&
        c.body.message_id === 42 &&
        Array.isArray(c.body.reaction) &&
        c.body.reaction.length === 0
    )
    expect(sendIdx).toBeGreaterThan(-1)
    expect(clearIdx).toBeGreaterThan(sendIdx)
    bridge.stopWatching()
  })
})
