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
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge } from './telegram-bridge'
import { telegramReplyAccount } from './telegram-bridge-delivery'
import type { TelegramBotCredential } from './telegram-credential-store'
import { TelegramRecentContext } from './telegram-recent-context'
import { drainTelegramOutboxForBot, TelegramAnswerProgress } from './telegram-reply-drain'
import { TelegramRouter } from './telegram-router'
import { TelegramStateStore } from './telegram-state-store'

const FAKE_TOKEN = ['100001001', `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const FIXED_NOW_MS = 1_700_000_100_000
let knownDelivery = false
const CRED: TelegramBotCredential = {
  telegramBotId: '100001001',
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
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000
  })
}

function extractFirstCallbackData(replyMarkup: unknown): string {
  if (
    typeof replyMarkup !== 'object' ||
    replyMarkup === null ||
    !('inline_keyboard' in replyMarkup)
  ) {
    return ''
  }
  const kb = replyMarkup.inline_keyboard
  const btn: unknown = Array.isArray(kb) && Array.isArray(kb[0]) ? kb[0][0] : null
  return typeof btn === 'object' &&
    btn !== null &&
    'callback_data' in btn &&
    typeof btn.callback_data === 'string'
    ? btn.callback_data
    : ''
}

describe('TelegramBridge', () => {
  const dirs: string[] = []
  const servers: FakeTelegramServer[] = []

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.close()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function makeDummyHost(): ExternalConversationHost {
    return {}
  }

  async function createHarness() {
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const baseUrl = await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: 100001001,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c10fe_bot'
    })
    const dir = mkdtempSync(join(tmpdir(), 'telegram-bridge-'))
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

  it('starts a first DM when seam.send throws external_conversation_not_found, cleans up slot on failure, and deduplicates outbox rows', async () => {
    const { fake, stateStore, client, bot, router } = await createHarness()
    const linked = new Set<string>()
    let watchListener: ((e: ConversationEvent | ConversationSnapshot) => void) | null = null
    const startSpy = vi.fn(async (_h, key: { source: 'telegram'; externalId: string }) => {
      linked.add(key.externalId)
      return { conversation: key, initial: { outcome: 'accepted' as const } }
    })
    const sendSpy = vi.fn(async (_h, key: { source: 'telegram'; externalId: string }) => {
      if (!linked.has(key.externalId)) {
        throw new Error('external_conversation_not_found')
      }
      return { outcome: 'accepted' as const }
    })
    const cancelSpy = vi.fn(async () => ({ outcome: 'accepted' as const }))
    const owedRows: JournalConnectorReplyRow[] = []
    const sentRows: { account: string; deliveryId: string }[] = []
    const journal: ConnectorReplyJournal = {
      read: async () => [],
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
    const seamStub: Pick<
      ExternalConversationSeam,
      'watch' | 'send' | 'start' | 'cancel' | 'linkedChat'
    > & { receipts: { known: () => boolean } } = {
      receipts: { known: () => knownDelivery },
      watch: (_h, cb) => {
        watchListener = cb
        return () => {
          watchListener = null
        }
      },
      // Simulate real seam: linkedChat returns null until started, and send throws not_found.
      linkedChat: (key) =>
        linked.has(key.externalId) ? { sessionId: 's-1', worktreeId: 'ws-scout' } : null,
      send: sendSpy,
      start: startSpy,
      cancel: cancelSpy
    }
    const bridge = new TelegramBridge({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double matching real seam throw semantics
      seam: () => seamStub as unknown as ExternalConversationSeam,
      host: makeDummyHost,
      stateStore,
      getClient: (id) => (id === '100001001' ? client : null),
      listConnectedBotIds: () => ['100001001'],
      getBotForTelegramId: () => bot,
      replyJournal: () => journal,
      now: () => FIXED_NOW_MS
    })

    const firstDm = await router.routeUpdate(CRED, {
      update_id: 1,
      message: {
        message_id: 10,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya', last_name: 'Lin' },
        date: Math.floor(FIXED_NOW_MS / 1000),
        text: 'hello scout'
      }
    })
    expect(firstDm.kind).toBe('message')
    if (firstDm.kind === 'message') {
      await bridge.dispatchInbound(firstDm)
    }
    expect(startSpy).toHaveBeenCalledTimes(1)
    expect(sendSpy).not.toHaveBeenCalled()

    // Stop button refuses strangers and lets owner or invited members cancel via seam.
    bot.members = [
      { id: '600001', name: 'Sam Rivera', source: 'telegram', workspaceId: '100001001' }
    ]
    const workingMsg = fake.recordedCalls.find(
      (c) => c.method === 'sendMessage' && c.body.text === 'Working on it…'
    )
    const stopData = extractFirstCallbackData(workingMsg?.body.reply_markup)
    expect(stopData).toMatch(/^s:/)
    const strangerStop = await router.routeUpdate(CRED, {
      update_id: 20,
      callback_query: {
        id: 'cb-stop-stranger',
        from: { id: 999999, is_bot: false, first_name: 'Stranger' },
        data: stopData
      }
    })
    if (strangerStop.kind === 'callback') {
      await bridge.handleCallback(strangerStop)
    }
    expect(cancelSpy).toHaveBeenCalledTimes(0)
    expect(
      fake.recordedCalls.some(
        (c) =>
          c.method === 'answerCallbackQuery' &&
          c.body.callback_query_id === 'cb-stop-stranger' &&
          c.body.text === 'Only the owner or invited people can stop this.' &&
          c.body.show_alert === true
      )
    ).toBe(true)

    const memberStop = await router.routeUpdate(CRED, {
      update_id: 21,
      callback_query: {
        id: 'cb-stop-member',
        from: { id: 600001, is_bot: false, first_name: 'Sam', last_name: 'Rivera' },
        data: stopData
      }
    })
    if (memberStop.kind === 'callback') {
      await bridge.handleCallback(memberStop)
    }
    expect(cancelSpy).toHaveBeenCalledTimes(1)

    const stopCb = await router.routeUpdate(CRED, {
      update_id: 2,
      callback_query: {
        id: 'cb-stop',
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        data: stopData
      }
    })
    if (stopCb.kind === 'callback') {
      await bridge.handleCallback(stopCb)
    }
    expect(cancelSpy).toHaveBeenCalledTimes(2)

    // Two journal rows sharing answerDeliveryId are delivered ONCE and both acked.
    const extId = 'telegram:100001001:500001:dm'
    owedRows.push(
      {
        account: telegramReplyAccount('100001001'),
        deliveryId: 'd-1',
        conversation: { source: 'telegram', externalId: extId },
        sessionId: 's-1',
        epoch: 'e-1',
        messageId: 'm-1',
        queued: false,
        fill: {
          answerDeliveryId: 'ans-1',
          outcome: 'answered',
          prose: 'Single reply',
          tookMs: 2000,
          filledAt: FIXED_NOW_MS
        }
      },
      {
        account: telegramReplyAccount('100001001'),
        deliveryId: 'd-2',
        conversation: { source: 'telegram', externalId: extId },
        sessionId: 's-1',
        epoch: 'e-1',
        messageId: 'm-2',
        queued: false,
        fill: {
          answerDeliveryId: 'ans-1',
          outcome: 'answered',
          prose: 'Single reply',
          tookMs: 2000,
          filledAt: FIXED_NOW_MS
        }
      }
    )
    watchListener!({
      kind: 'turn-ended',
      conversation: { source: 'telegram', externalId: extId },
      worktreeId: 'ws-scout',
      paneKey: 'pane-1',
      origin: 'delivery',
      turnId: 1,
      stopReason: 'success',
      at: FIXED_NOW_MS
    })
    await vi.waitFor(() => {
      expect(sentRows).toHaveLength(2)
    })
    const deliveredReplies = fake.recordedCalls.filter(
      (c) => c.method === 'sendMessage' && String(c.body.text ?? '').includes('Single reply')
    )
    expect(deliveredReplies).toHaveLength(1)
    expect(fake.recordedCalls.some((c) => c.method === 'deleteMessage')).toBe(true)

    // Permanent 403 send failure marks the row sent so it cannot wedge the outbox.
    fake.injectNextError(FAKE_TOKEN, 'sendMessage', {
      status: 403,
      errorCode: 403,
      description: 'Forbidden: bot was blocked by the user'
    })
    owedRows.push({
      account: telegramReplyAccount('100001001'),
      deliveryId: 'd-perm',
      conversation: { source: 'telegram', externalId: extId },
      sessionId: 's-1',
      epoch: 'e-1',
      messageId: 'm-3',
      queued: false,
      fill: {
        answerDeliveryId: 'ans-perm',
        outcome: 'answered',
        prose: 'Cannot deliver',
        filledAt: FIXED_NOW_MS + 2
      }
    })
    await bridge.drainReplies('100001001')
    expect(owedRows).toHaveLength(0)

    // When seam.send throws an unexpected error, dispatchInbound cleans up its Working status slot.
    const deleteBefore = fake.recordedCalls.filter((c) => c.method === 'deleteMessage').length
    sendSpy.mockRejectedValueOnce(new Error('seam_exploded'))
    const secondDm = await router.routeUpdate(CRED, {
      update_id: 3,
      message: {
        message_id: 11,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: Math.floor(FIXED_NOW_MS / 1000),
        text: 'trigger error'
      }
    })
    if (secondDm.kind === 'message') {
      await expect(bridge.dispatchInbound(secondDm)).rejects.toThrow('seam_exploded')
    }
    expect(fake.recordedCalls.filter((c) => c.method === 'deleteMessage').length).toBeGreaterThan(
      deleteBefore
    )
    bridge.stopWatching()
  })

  it('reuses one status card for mid-turn follow-ups, scopes Stop to turnId, and ignores late Stop taps', async () => {
    const { fake, stateStore, client, bot, router } = await createHarness()
    let watchListener: ((e: ConversationEvent | ConversationSnapshot) => void) | null = null
    const cancelSpy = vi.fn(async () => ({ outcome: 'accepted' as const }))
    let refuseStart = false
    const owedRows: JournalConnectorReplyRow[] = []
    const journal: ConnectorReplyJournal = {
      read: async () => [],
      fillOutcomes: async () => false,
      readOwed: async () => [...owedRows],
      sent: async () => {
        owedRows.length = 0
      }
    }
    const seamStub: Pick<
      ExternalConversationSeam,
      'watch' | 'send' | 'start' | 'cancel' | 'linkedChat'
    > & { receipts: { known: () => boolean } } = {
      receipts: { known: () => knownDelivery },
      watch: (_h, cb) => {
        watchListener = cb
        return () => {
          watchListener = null
        }
      },
      linkedChat: () => null,
      send: async () => ({ outcome: 'accepted' as const }),
      start: async (_h, key) => ({
        conversation: key,
        initial: refuseStart
          ? { outcome: 'refused' as const, reason: 'chat_gone' as const }
          : { outcome: 'accepted' as const }
      }),
      cancel: cancelSpy
    }
    const bridge = new TelegramBridge({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double for slot bookkeeping
      seam: () => seamStub as unknown as ExternalConversationSeam,
      host: makeDummyHost,
      stateStore,
      getClient: (id) => (id === '100001001' ? client : null),
      listConnectedBotIds: () => ['100001001'],
      getBotForTelegramId: () => bot,
      replyJournal: () => journal,
      now: () => FIXED_NOW_MS
    })
    const extId = 'telegram:100001001:500001:dm'
    const baseEv = {
      conversation: { source: 'telegram' as const, externalId: extId },
      worktreeId: 'ws-scout',
      paneKey: 'pane-1'
    }
    const emitStart = (at: number, deliveryId: string) =>
      watchListener!({ ...baseEv, kind: 'turn-started', at, deliveryId })
    const tapStop = async (updateId: number, id: string, data: string) => {
      const cb = await router.routeUpdate(CRED, {
        update_id: updateId,
        callback_query: { id, from: { id: 500001, is_bot: false, first_name: 'Maya' }, data }
      })
      if (cb.kind === 'callback') {
        await bridge.handleCallback(cb)
      }
      return cb
    }
    const finishTurn = async (turnId: number, msgNum: number, prose: string) => {
      const deliveryId = `tg:100001001:500001:${msgNum}`
      owedRows.push({
        account: telegramReplyAccount('100001001'),
        deliveryId,
        conversation: baseEv.conversation,
        sessionId: 's-1',
        epoch: 'e-1',
        messageId: `m-${msgNum}`,
        queued: false,
        fill: {
          answerDeliveryId: `ans-${msgNum}`,
          outcome: 'answered',
          prose,
          tookMs: 2000,
          filledAt: FIXED_NOW_MS
        }
      })
      watchListener!({
        ...baseEv,
        kind: 'turn-ended',
        origin: 'delivery',
        turnId,
        answerDeliveryId: deliveryId,
        stopReason: 'success',
        at: FIXED_NOW_MS
      })
      await vi.waitFor(() => expect(owedRows).toHaveLength(0))
    }
    for (const [updateId, messageId] of [
      [1, 10],
      [2, 11]
    ]) {
      const routed = await router.routeUpdate(CRED, {
        update_id: updateId!,
        message: {
          message_id: messageId!,
          chat: { id: 500001, type: 'private' },
          from: { id: 500001, is_bot: false, first_name: 'Maya' },
          date: Math.floor(FIXED_NOW_MS / 1000),
          text: `message ${messageId}`
        }
      })
      if (routed.kind === 'message') {
        await bridge.dispatchInbound(routed)
      }
      if (messageId === 10) {
        emitStart(1001, 'tg:100001001:500001:10')
      }
    }
    const statuses = fake.recordedCalls.filter(
      (c) => c.method === 'sendMessage' && c.body.text === 'Working on it…'
    )
    expect(statuses).toHaveLength(1)

    // A refused third message while turn 1 runs opens no status and leaves turn 1's status intact.
    refuseStart = true
    const refusedMsg = await router.routeUpdate(CRED, {
      update_id: 5,
      message: {
        message_id: 13,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: Math.floor(FIXED_NOW_MS / 1000),
        text: 'refused'
      }
    })
    if (refusedMsg.kind === 'message') {
      await bridge.dispatchInbound(refusedMsg)
    }
    refuseStart = false
    expect(fake.recordedCalls.filter((c) => c.method === 'deleteMessage')).toHaveLength(0)
    const stopToken = extractFirstCallbackData(statuses[0]!.body.reply_markup)
    await tapStop(6, 'cb-stop-first', stopToken)
    expect(cancelSpy).toHaveBeenCalledTimes(1)
    expect(cancelSpy).toHaveBeenLastCalledWith(
      expect.anything(),
      baseEv.conversation,
      'tg-stop:cb-stop-first',
      1001
    )

    // Turn 1 answers only message 10 (non-steering agent or race): status stays live for message 11.
    await finishTurn(1001, 10, 'First answer')
    expect(fake.recordedCalls.filter((c) => c.method === 'deleteMessage')).toHaveLength(0)

    // Message 11 starts its own turn: Stop rebinds to turn 2's turnId on the kept status message.
    emitStart(2002, 'tg:100001001:500001:11')
    await tapStop(7, 'cb-stop-second', stopToken)
    expect(cancelSpy).toHaveBeenCalledTimes(2)
    expect(cancelSpy).toHaveBeenLastCalledWith(
      expect.anything(),
      baseEv.conversation,
      'tg-stop:cb-stop-second',
      2002
    )

    // Once message 11 is also answered, the status message closes and late Stop taps are ignored.
    await finishTurn(2002, 11, 'Second answer')
    expect(fake.recordedCalls.filter((c) => c.method === 'deleteMessage')).toHaveLength(1)
    expect((await tapStop(3, 'cb-stop-late', stopToken)).kind).toBe('callback')
    expect(cancelSpy).toHaveBeenCalledTimes(2)

    // A repeat of a delivery the seam already recorded gets no reaction and no status message.
    const callsBefore = fake.recordedCalls.length
    const repeat = await router.routeUpdate(CRED, {
      update_id: 4,
      message: {
        message_id: 12,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: Math.floor(FIXED_NOW_MS / 1000),
        text: 'seen before the restart'
      }
    })
    expect(repeat.kind).toBe('message')
    knownDelivery = true
    try {
      if (repeat.kind === 'message') {
        await bridge.dispatchInbound(repeat)
      }
    } finally {
      knownDelivery = false
    }
    expect(fake.recordedCalls).toHaveLength(callsBefore)
    bridge.stopWatching()
  })

  it('waits out a retry-after on every drain path and retries a failed outbox read', async () => {
    const { fake, stateStore, client, bot } = await createHarness()
    const row: JournalConnectorReplyRow = {
      account: telegramReplyAccount('100001001'),
      deliveryId: 'd-rate',
      conversation: { source: 'telegram', externalId: 'telegram:100001001:500001:dm' },
      sessionId: 's-1',
      epoch: 'e-1',
      messageId: 'm-1',
      queued: false,
      fill: {
        answerDeliveryId: 'ans-rate',
        outcome: 'answered',
        prose: 'Rate limited answer',
        filledAt: FIXED_NOW_MS
      }
    }
    const sent = vi.fn(async () => undefined)
    const journal: ConnectorReplyJournal = {
      read: async () => [],
      fillOutcomes: async () => false,
      readOwed: async () => [row],
      sent
    }
    const bridge = new TelegramBridge({
      seam: () => null,
      host: makeDummyHost,
      stateStore,
      getClient: (id) => (id === '100001001' ? client : null),
      listConnectedBotIds: () => ['100001001'],
      getBotForTelegramId: () => bot,
      replyJournal: () => journal,
      now: () => FIXED_NOW_MS
    })
    fake.injectNextError(FAKE_TOKEN, 'sendMessage', {
      status: 429,
      errorCode: 429,
      description: 'Too Many Requests: retry later',
      retryAfterSec: 30
    })
    await bridge.drainReplies('100001001')
    await bridge.drainReplies()
    expect(fake.recordedCalls.filter((c) => c.method === 'sendMessage')).toHaveLength(1)
    expect(sent).not.toHaveBeenCalled()
    bridge.stopWatching()

    const onRetryAfter = vi.fn()
    await drainTelegramOutboxForBot({
      journal: {
        ...journal,
        readOwed: async () => {
          throw new Error('journal busy')
        }
      },
      telegramBotId: '100001001',
      client,
      stateStore,
      getBot: () => bot,
      finishSlot: async () => undefined,
      progress: new TelegramAnswerProgress(),
      onRetryAfter,
      now: () => FIXED_NOW_MS
    })
    expect(onRetryAfter).toHaveBeenCalledWith(15_000)
  })

  it('masks raisedBy=orca prompts in groups, lets invited members approve, refuses strangers, and delivers scheduled replies', async () => {
    const { fake, stateStore, client, bot, router } = await createHarness()
    bot.members = [
      { id: '600001', name: 'Sam Rivera', source: 'telegram', workspaceId: '100001001' }
    ]
    let watchListener: ((e: ConversationEvent | ConversationSnapshot) => void) | null = null
    const answerSpy = vi.fn(async () => ({ outcome: 'accepted' as const }))
    const seamStub: Pick<ExternalConversationSeam, 'watch' | 'answer'> = {
      watch: (_h, cb) => {
        watchListener = cb
        return () => {
          watchListener = null
        }
      },
      answer: answerSpy
    }
    const bridge = new TelegramBridge({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double exercising watch+answer only
      seam: () => seamStub as ExternalConversationSeam,
      host: makeDummyHost,
      stateStore,
      getClient: (id) => (id === '100001001' ? client : null),
      listConnectedBotIds: () => ['100001001'],
      getBotForTelegramId: () => bot,
      now: () => FIXED_NOW_MS
    })
    bridge.startWatching()

    // Group prompt raised by Orca masks sensitive tool/summary details.
    watchListener!({
      kind: 'prompt',
      conversation: { source: 'telegram', externalId: 'telegram:100001001:-100500:chain:1' },
      worktreeId: 'ws-scout',
      paneKey: 'pane-1',
      prompt: {
        kind: 'approval',
        promptId: 'prompt-orca',
        tool: 'bash',
        summary: 'SECRET_TOKEN_CMD',
        raisedBy: 'orca',
        options: [{ id: 'allow', label: 'PRIVATE_PROJECT_NAME' }]
      }
    })
    await vi.waitFor(() => {
      expect(
        fake.recordedCalls.some(
          (c) => c.method === 'sendMessage' && c.body.text === 'Needs attention in Orca.'
        )
      ).toBe(true)
    })
    expect(JSON.stringify(fake.recordedCalls)).not.toMatch(/SECRET_TOKEN_CMD|PRIVATE_PROJECT_NAME/)

    // A prompt longer than one Telegram message is cut to fit instead of being rejected.
    watchListener!({
      kind: 'prompt',
      conversation: { source: 'telegram', externalId: 'telegram:100001001:500009:dm' },
      worktreeId: 'ws-scout',
      paneKey: 'pane-1',
      prompt: {
        kind: 'approval',
        promptId: 'prompt-long',
        tool: 'bash',
        summary: 'L'.repeat(5000),
        raisedBy: 'conversation',
        options: [{ id: 'allow', label: 'Approve' }]
      }
    })
    await vi.waitFor(() => {
      expect(
        fake.recordedCalls.some(
          (c) => c.method === 'sendMessage' && String(c.body.text ?? '').length === 4096
        )
      ).toBe(true)
    })

    // Conversation DM prompt shows summary, refuses strangers, and allows owner or invited members to approve.
    watchListener!({
      kind: 'prompt',
      conversation: { source: 'telegram', externalId: 'telegram:100001001:500001:dm' },
      worktreeId: 'ws-scout',
      paneKey: 'pane-1',
      prompt: {
        kind: 'approval',
        promptId: 'prompt-1',
        tool: 'bash',
        summary: 'Run database migration?',
        raisedBy: 'conversation',
        options: [
          { id: 'allow', label: 'Approve' },
          { id: 'deny', label: 'Deny' }
        ]
      }
    })
    await vi.waitFor(() => {
      expect(
        fake.recordedCalls.some(
          (c) =>
            c.method === 'sendMessage' &&
            String(c.body.text ?? '').includes('Run database migration?')
        )
      ).toBe(true)
    })

    const sentPrompt = fake.recordedCalls.find(
      (c) =>
        c.method === 'sendMessage' && String(c.body.text ?? '').includes('Run database migration?')
    )
    const approveData = extractFirstCallbackData(sentPrompt?.body.reply_markup)
    expect(approveData).toMatch(/^p:[0-9a-f]+:0$/)
    expect(approveData.length).toBeLessThanOrEqual(64)

    const unauth = await router.routeUpdate(CRED, {
      update_id: 901,
      callback_query: {
        id: 'cb-unauth',
        from: { id: 999999, is_bot: false, first_name: 'Intruder' },
        data: approveData
      }
    })
    if (unauth.kind === 'callback') {
      await bridge.handleCallback(unauth)
    }
    expect(answerSpy).not.toHaveBeenCalled()
    expect(
      fake.recordedCalls.some(
        (c) =>
          c.method === 'answerCallbackQuery' &&
          c.body.callback_query_id === 'cb-unauth' &&
          c.body.text === 'Only the owner or invited people can answer this.' &&
          c.body.show_alert === true
      )
    ).toBe(true)

    // A failed callback acknowledgement, then a refused answer: no check mark, prompt still open.
    const tapAsOwner = async (updateId: number) => {
      const tap = await router.routeUpdate(CRED, {
        update_id: updateId,
        callback_query: {
          id: `cb-owner-${updateId}`,
          from: { id: 500001, is_bot: false, first_name: 'Maya', last_name: 'Lin' },
          data: approveData
        }
      })
      if (tap.kind === 'callback') {
        await bridge.handleCallback(tap)
      }
    }
    fake.injectNextError(FAKE_TOKEN, 'answerCallbackQuery', {
      status: 500,
      errorCode: 500,
      description: 'Internal Server Error'
    })
    await tapAsOwner(902)
    expect(answerSpy).not.toHaveBeenCalled()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: one refused Delivery from the accepted-only spy
    answerSpy.mockResolvedValueOnce({ outcome: 'refused', reason: 'chat_gone' } as never)
    await tapAsOwner(903)
    expect(fake.recordedCalls.some((c) => c.method === 'editMessageText')).toBe(false)
    await tapAsOwner(904)
    expect(fake.recordedCalls.some((c) => c.method === 'editMessageText')).toBe(true)
    expect(answerSpy).toHaveBeenCalledWith(
      expect.anything(),
      { source: 'telegram', externalId: 'telegram:100001001:500001:dm' },
      'prompt-1',
      'allow',
      expect.objectContaining({
        deliveryId: 'tg-answer:cb-owner-904',
        asker: expect.objectContaining({ userId: '500001', role: 'owner' }),
        reply: expect.objectContaining({ account: 'telegram:100001001' })
      })
    )

    // Invited member can approve an approval prompt in a group thread; stranger is refused.
    watchListener!({
      kind: 'prompt',
      conversation: { source: 'telegram', externalId: 'telegram:100001001:-100500:chain:1' },
      worktreeId: 'ws-scout',
      paneKey: 'pane-1',
      prompt: {
        kind: 'approval',
        promptId: 'prompt-member',
        tool: 'bash',
        summary: 'Deploy staging?',
        raisedBy: 'conversation',
        options: [
          { id: 'allow', label: 'Approve' },
          { id: 'deny', label: 'Deny' }
        ]
      }
    })
    await vi.waitFor(() => {
      expect(
        fake.recordedCalls.some(
          (c) => c.method === 'sendMessage' && String(c.body.text ?? '').includes('Deploy staging?')
        )
      ).toBe(true)
    })
    const memberPrompt = fake.recordedCalls.find(
      (c) => c.method === 'sendMessage' && String(c.body.text ?? '').includes('Deploy staging?')
    )
    const memberApproveData = extractFirstCallbackData(memberPrompt?.body.reply_markup)
    const memberTap = await router.routeUpdate(CRED, {
      update_id: 905,
      callback_query: {
        id: 'cb-member',
        from: { id: 600001, is_bot: false, first_name: 'Sam', last_name: 'Rivera' },
        data: memberApproveData
      }
    })
    if (memberTap.kind === 'callback') {
      await bridge.handleCallback(memberTap)
    }
    expect(answerSpy).toHaveBeenCalledWith(
      expect.anything(),
      { source: 'telegram', externalId: 'telegram:100001001:-100500:chain:1' },
      'prompt-member',
      'allow',
      expect.objectContaining({
        deliveryId: 'tg-answer:cb-member',
        asker: expect.objectContaining({ userId: '600001', role: 'member' }),
        reply: expect.objectContaining({ account: 'telegram:100001001' })
      })
    )
    expect(
      fake.recordedCalls.some(
        (c) =>
          c.method === 'editMessageText' &&
          String(c.body.text ?? '').includes('✓ Approve by Sam Rivera')
      )
    ).toBe(true)
    bridge.stopWatching()
  })
})
