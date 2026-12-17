import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ConversationChatHost } from '../external-conversations/external-conversation-chat'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import {
  telegramConversationExternalId,
  type TelegramConversationTarget
} from './telegram-addressing'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge } from './telegram-bridge'
import { telegramReplyAccount } from './telegram-bridge-delivery'
import { createTelegramTurnUi } from './telegram-bridge-slots'
import type { TelegramBotCredential } from './telegram-credential-store'
import { TelegramRecentContext } from './telegram-recent-context'
import { TelegramRouter } from './telegram-router'
import { TelegramStateStore } from './telegram-state-store'

const BOT_ID = '100001001'
const FAKE_TOKEN = [BOT_ID, `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const TARGET: TelegramConversationTarget = { kind: 'dm', telegramBotId: BOT_ID, chatId: 100 }
const EXTERNAL_ID = telegramConversationExternalId(TARGET)

describe('TelegramTurnSlots', () => {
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
    const dir = mkdtempSync(join(tmpdir(), 'telegram-bridge-slots-'))
    dirs.push(dir)
    const stateStore = new TelegramStateStore(join(dir, 'state.json'))
    const client = new TelegramBotApiClient({ token: FAKE_TOKEN, apiBaseUrl: baseUrl })
    const slots = createTelegramTurnUi({ stateStore, now: () => 1_000 })
    // The clock keeps advancing in real time so fetch's own socket timers still fire against the
    // fake server; tests jump past the 4.5s typing refresh explicitly.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    return {
      stateStore,
      client,
      slots,
      sendChatAction: vi.spyOn(client, 'sendChatAction'),
      deleteMessage: vi.spyOn(client, 'deleteMessage'),
      addMessageToThread: vi.spyOn(stateStore, 'addMessageToThread')
    }
  }

  it('cancels an in-flight open when clearBot runs before sendMessage settles', async () => {
    const { client, slots, sendChatAction, deleteMessage, addMessageToThread } =
      await createHarness()
    const sendMessage = vi.spyOn(client, 'sendMessage')

    const opening = slots.open({
      accountId: BOT_ID,
      externalId: EXTERNAL_ID,
      deliveryId: 'd-10',
      meta: { client, target: TARGET, replyToMessageId: 10 }
    })
    expect(sendChatAction).toHaveBeenCalledTimes(1)
    slots.clearAccount(BOT_ID)
    const slot = await opening

    expect(slot.active).toBe(false)
    expect(slot.meta.typingTimer).toBeUndefined()
    expect(slots.turns.size).toBe(0)
    expect(slots.stops.size).toBe(0)
    expect(addMessageToThread).not.toHaveBeenCalled()
    const status = await sendMessage.mock.results[0]!.value
    expect(deleteMessage).toHaveBeenCalledWith({ chatId: 100, messageId: status.message_id })

    await vi.advanceTimersByTimeAsync(20_000)
    expect(sendChatAction).toHaveBeenCalledTimes(1)
  })

  it('deletes the status message when clearBot runs after sendMessage resolved', async () => {
    const { client, slots, sendChatAction, deleteMessage, addMessageToThread } =
      await createHarness()
    const send = client.sendMessage.bind(client)
    let statusMessageId: number | undefined
    vi.spyOn(client, 'sendMessage').mockImplementation(async (params) => {
      const message = await send(params)
      statusMessageId = message.message_id
      slots.clearAccount(BOT_ID)
      return message
    })

    const slot = await slots.open({
      accountId: BOT_ID,
      externalId: EXTERNAL_ID,
      deliveryId: 'd-10',
      meta: { client, target: TARGET, replyToMessageId: 10 }
    })

    expect(slot.active).toBe(false)
    expect(slot.statusRef).toBeUndefined()
    expect(slots.turns.size).toBe(0)
    expect(slots.stops.size).toBe(0)
    expect(addMessageToThread).not.toHaveBeenCalled()
    expect(deleteMessage).toHaveBeenCalledWith({ chatId: 100, messageId: statusMessageId })

    await vi.advanceTimersByTimeAsync(20_000)
    expect(sendChatAction).toHaveBeenCalledTimes(1)
  })

  it('does not cancel another bot opening slot when clearBot targets a different bot', async () => {
    const { client, slots, deleteMessage } = await createHarness()

    const opening = slots.open({
      accountId: BOT_ID,
      externalId: EXTERNAL_ID,
      deliveryId: 'd-10',
      meta: { client, target: TARGET, replyToMessageId: 10 }
    })
    slots.clearAccount('200002002')
    const slot = await opening

    expect(slot.active).toBe(true)
    expect(slots.turns.get(EXTERNAL_ID)).toEqual([slot])
    expect(slots.stops.get(`t:${slot.stopToken}`)?.externalId).toBe(EXTERNAL_ID)
    expect(deleteMessage).not.toHaveBeenCalled()

    slots.clearAccount()
  })

  it('retires the slot if addMessageToThread throws during open', async () => {
    const { client, slots, sendChatAction, deleteMessage, addMessageToThread } =
      await createHarness()
    const sendMessage = vi.spyOn(client, 'sendMessage')
    addMessageToThread.mockRejectedValue(new Error('disk full'))

    await expect(
      slots.open({
        accountId: BOT_ID,
        externalId: EXTERNAL_ID,
        deliveryId: 'd-10',
        meta: { client, target: TARGET, replyToMessageId: 10 }
      })
    ).rejects.toThrow('disk full')
    expect(slots.turns.size).toBe(0)
    expect(slots.stops.size).toBe(0)
    const status = await sendMessage.mock.results[0]!.value
    expect(deleteMessage).toHaveBeenCalledWith({ chatId: 100, messageId: status.message_id })

    await vi.advanceTimersByTimeAsync(20_000)
    expect(sendChatAction).toHaveBeenCalledTimes(1)
  })

  it('closes gone turns without killing lagging status, keeps new slot across unlink, and sweeps pre-restart status messages', async () => {
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const baseUrl = await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: Number(BOT_ID),
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c10fe_bot'
    })
    const dir = mkdtempSync(join(tmpdir(), 'telegram-bridge-liveness-'))
    dirs.push(dir)
    const statePath = join(dir, 'state.json')
    const stateStore = new TelegramStateStore(statePath)
    const client = new TelegramBotApiClient({ token: FAKE_TOKEN, apiBaseUrl: baseUrl })
    const nowMs = 1_700_000_100_000
    const bot: Bot = BotSchema.parse({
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
      createdAt: nowMs,
      updatedAt: nowMs
    })
    const cred: TelegramBotCredential = {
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
    const router = new TelegramRouter({
      stateStore,
      recentContext: new TelegramRecentContext(),
      getBot: () => bot,
      now: () => nowMs
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })

    const extId = `telegram:${BOT_ID}:500001:dm`
    let watchListener: ((e: ConversationEvent | ConversationSnapshot) => void) | null = null
    let linkedSession: string | null = 'sess-1'
    let conversationExists = true
    let unlinkOnNextSend = false
    const cancelSpy = vi.fn(async () => ({ outcome: 'accepted' as const }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow chat host double for liveness test
    const chatHost = {
      current: () => ({
        deps: {
          store: {
            getConversation: (id: string) =>
              conversationExists && id === linkedSession ? { currentFence: 1 } : null
          }
        },
        // Intentionally undefined to confirm lagging published work never closes a live turn.
        publishedWork: () => undefined
      })
    } as unknown as ConversationChatHost
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double for liveness and unlink tests
    const seamStub = {
      receipts: { known: () => false },
      watch: (_h: unknown, cb: (e: ConversationEvent | ConversationSnapshot) => void) => {
        watchListener = cb
        return () => {
          watchListener = null
        }
      },
      linkedChat: () =>
        linkedSession ? { sessionId: linkedSession, worktreeId: 'ws-scout' } : null,
      send: async () => {
        if (unlinkOnNextSend) {
          unlinkOnNextSend = false
          linkedSession = null
          watchListener?.({
            kind: 'unlinked',
            conversation: { source: 'telegram', externalId: extId },
            worktreeId: 'ws-scout',
            paneKey: 'pane-1'
          })
          return { outcome: 'refused' as const, reason: 'chat_gone' as const }
        }
        return { outcome: 'accepted' as const }
      },
      start: async (_h: unknown, key: { source: 'telegram'; externalId: string }) => {
        linkedSession = 'sess-2'
        conversationExists = true
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      cancel: cancelSpy
    } as unknown as ExternalConversationSeam

    const makeBridge = (store: TelegramStateStore, replyJournal?: ConnectorReplyJournal) =>
      new TelegramBridge({
        seam: () => seamStub,
        host: () => ({ chat: chatHost }),
        stateStore: store,
        getClient: (id) => (id === BOT_ID ? client : null),
        listConnectedBotIds: () => [BOT_ID],
        getBotForTelegramId: () => bot,
        ...(replyJournal ? { replyJournal: () => replyJournal } : {}),
        now: () => nowMs
      })
    const sendDm = async (
      bridge: TelegramBridge,
      updateId: number,
      msgId: number,
      text: string
    ) => {
      const routed = await router.routeUpdate(cred, {
        update_id: updateId,
        message: {
          message_id: msgId,
          chat: { id: 500001, type: 'private' },
          from: { id: 500001, is_bot: false, first_name: 'Maya', last_name: 'Lin' },
          date: Math.floor(nowMs / 1000),
          text
        }
      })
      if (routed.kind === 'message') {
        await bridge.dispatchInbound(routed)
      }
    }
    const deletes = () => fake.recordedCalls.filter((c) => c.method === 'deleteMessage')
    const typings = () => fake.recordedCalls.filter((c) => c.method === 'sendChatAction').length
    const clears = (msgId: number) =>
      fake.recordedCalls.filter(
        (c) =>
          c.method === 'setMessageReaction' &&
          c.body.message_id === msgId &&
          Array.isArray(c.body.reaction) &&
          c.body.reaction.length === 0
      )

    const bridge = makeBridge(stateStore)

    // 1. Live turn with unpublished work stays open past multiple ticks; deleting the conversation closes it on next tick.
    await sendDm(bridge, 1, 10, 'live turn')
    const typingWhileLive = typings()
    await vi.advanceTimersByTimeAsync(15_000)
    await vi.waitFor(() => expect(typings()).toBeGreaterThan(typingWhileLive))
    expect(deletes()).toHaveLength(0)

    conversationExists = false
    await vi.advanceTimersByTimeAsync(4_600)
    await vi.waitFor(() => expect(deletes()).toHaveLength(1))
    await vi.waitFor(() => expect(clears(10)).toHaveLength(1))
    const typingAfterGone = typings()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(typings()).toBe(typingAfterGone)

    // 2. Unlink triggered by a new message closes only the stale admitted slot and keeps the new message's slot + Stop + 👀.
    conversationExists = true
    await sendDm(bridge, 2, 11, 'stale turn')
    const staleStatusCount = fake.recordedCalls.filter(
      (c) => c.method === 'sendMessage' && c.body.text === 'Working on it…'
    ).length
    unlinkOnNextSend = true
    await sendDm(bridge, 3, 12, 'triggers unlink then starts fresh')
    await vi.waitFor(() => expect(deletes()).toHaveLength(2))
    await vi.waitFor(() => expect(clears(11)).toHaveLength(1))
    expect(clears(12)).toHaveLength(0)
    const workingMsgs = fake.recordedCalls.filter(
      (c) => c.method === 'sendMessage' && c.body.text === 'Working on it…'
    )
    expect(workingMsgs).toHaveLength(staleStatusCount + 1)
    const newMarkup = workingMsgs.at(-1)?.body.reply_markup
    const newKb =
      typeof newMarkup === 'object' && newMarkup !== null && 'inline_keyboard' in newMarkup
        ? newMarkup.inline_keyboard
        : null
    const newBtn: unknown = Array.isArray(newKb) && Array.isArray(newKb[0]) ? newKb[0][0] : null
    const newStopData =
      typeof newBtn === 'object' &&
      newBtn !== null &&
      'callback_data' in newBtn &&
      typeof newBtn.callback_data === 'string'
        ? newBtn.callback_data
        : ''
    expect(newStopData).toMatch(/^s:/)
    const stopNew = await router.routeUpdate(cred, {
      update_id: 30,
      callback_query: {
        id: 'cb-stop-after-unlink',
        from: { id: 500001, is_bot: false, first_name: 'Maya', last_name: 'Lin' },
        data: newStopData
      }
    })
    if (stopNew.kind === 'callback') {
      await bridge.handleCallback(stopNew)
    }
    expect(cancelSpy).toHaveBeenCalledTimes(1)
    const typingAfterFreshStart = typings()
    await vi.advanceTimersByTimeAsync(10_000)
    await vi.waitFor(() => expect(typings()).toBeGreaterThan(typingAfterFreshStart))

    // 3. Standalone unlinked event clears only retired slots' 👀 — a new message arriving while
    // status deletion is in flight keeps its 👀 and slot.
    const realDelete = client.deleteMessage.bind(client)
    const holdDelete = Promise.withResolvers<void>()
    let holdOnce = true
    const deleteSpy = vi.spyOn(client, 'deleteMessage').mockImplementation(async (params) => {
      if (holdOnce) {
        holdOnce = false
        await holdDelete.promise
      }
      return realDelete(params)
    })
    watchListener!({
      kind: 'unlinked',
      conversation: { source: 'telegram', externalId: extId },
      worktreeId: 'ws-scout',
      paneKey: 'pane-2'
    })
    // Wait until unlink entered deleteMessage, then dispatch a brand-new message mid-cleanup.
    await vi.waitFor(() => expect(deleteSpy).toHaveBeenCalledTimes(1))
    await sendDm(bridge, 31, 120, 'arrived during unlink delete')
    holdDelete.resolve()
    await vi.waitFor(() => expect(deletes()).toHaveLength(3))
    await vi.waitFor(() => expect(clears(12)).toHaveLength(1))
    expect(clears(120)).toHaveLength(0)
    deleteSpy.mockRestore()
    bridge.stopWatching()

    // 4. Restart sweep runs out-of-band so replies never wait on a stalled stale deletion,
    // and retries transiently failed deletions on a later drain.
    const preRestart = makeBridge(stateStore)
    await sendDm(preRestart, 4, 13, 'cut by restart')
    expect(stateStore.listPendingStatusMessages(BOT_ID).length).toBeGreaterThanOrEqual(1)
    preRestart.stopWatching()
    await stateStore.flush()
    const typingAfterStop = typings()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(typings()).toBe(typingAfterStop)

    const owedRows: JournalConnectorReplyRow[] = []
    const journal: ConnectorReplyJournal = {
      read: async () => [...owedRows],
      fillOutcomes: async () => false,
      readOwed: async () => [...owedRows],
      sent: async (rows) => {
        for (const r of rows) {
          const idx = owedRows.findIndex((o) => o.deliveryId === r.deliveryId)
          if (idx !== -1) {
            owedRows.splice(idx, 1)
          }
        }
      }
    }
    const restartedStore = new TelegramStateStore(statePath)
    await restartedStore.load()
    const restarted = makeBridge(restartedStore, journal)
    const stalledSweep = Promise.withResolvers<void>()
    let stallFirst = true
    const sweepSpy = vi.spyOn(client, 'deleteMessage').mockImplementation(async (params) => {
      if (stallFirst) {
        stallFirst = false
        await stalledSweep.promise
      }
      return realDelete(params)
    })
    await restarted.drainReplies(BOT_ID)
    await vi.waitFor(() => expect(sweepSpy).toHaveBeenCalledTimes(1))

    // While the stale deletion is still stalled, a new reply drains and delivers immediately.
    owedRows.push({
      account: telegramReplyAccount(BOT_ID),
      deliveryId: `tg:${BOT_ID}:500001:99`,
      conversation: { source: 'telegram', externalId: extId },
      sessionId: 'sess-2',
      epoch: 'e-1',
      messageId: 'm-99',
      queued: false,
      fill: {
        answerDeliveryId: 'ans-99',
        outcome: 'answered',
        prose: 'Delivered while sweep stalled.',
        filledAt: nowMs
      }
    })
    await restarted.drainReplies(BOT_ID)
    expect(
      fake.recordedCalls.some(
        (c) =>
          c.method === 'sendMessage' &&
          String(c.body.text ?? '').includes('Delivered while sweep stalled.')
      )
    ).toBe(true)

    // Fail the stalled deletion transiently (502): stays pending until a later drain sweeps it.
    const deletesBeforeFail = deletes().length
    fake.injectNextError(FAKE_TOKEN, 'deleteMessage', {
      status: 502,
      errorCode: 502,
      description: 'Bad Gateway'
    })
    stalledSweep.resolve()
    await vi.waitFor(() => expect(deletes().length).toBeGreaterThan(deletesBeforeFail))
    expect(restartedStore.listPendingStatusMessages(BOT_ID).length).toBeGreaterThanOrEqual(1)
    sweepSpy.mockRestore()
    const deletesBeforeRetry = deletes().length
    // Repeat drain inside waitFor so a call skipped while the failed sweep is unwinding retries cleanly.
    await vi.waitFor(async () => {
      await restarted.drainReplies(BOT_ID)
      expect(restartedStore.listPendingStatusMessages(BOT_ID)).toEqual([])
    })
    expect(deletes().length).toBeGreaterThan(deletesBeforeRetry)
    const deletesAfterSweep = deletes().length
    await restarted.drainReplies(BOT_ID)
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(deletes()).toHaveLength(deletesAfterSweep)
    restarted.stopWatching()
  })

  it('Stop on a queued Telegram message cancels only B and keeps running turn A alive', async () => {
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const baseUrl = await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: Number(BOT_ID),
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c10fe_bot'
    })
    const dir = mkdtempSync(join(tmpdir(), 'orca-tg-qstop-'))
    dirs.push(dir)
    const store = new TelegramStateStore(join(dir, 'state.json'))
    const client = new TelegramBotApiClient({ token: FAKE_TOKEN, apiBaseUrl: baseUrl })
    const nowMs = 1_770_000_000_000
    const bot: Bot = BotSchema.parse({
      id: 'bot-1',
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
      createdAt: nowMs,
      updatedAt: nowMs
    })
    const cred: TelegramBotCredential = {
      telegramBotId: BOT_ID,
      botToken: FAKE_TOKEN,
      botUsername: 'scout_a8f29c10fe_bot',
      botName: 'Scout',
      botId: bot.id,
      ownerUserId: '500001',
      ownerName: 'Maya Lin',
      ownerUsername: 'mayalin',
      updatedAt: '2026-12-09T00:00:00.000Z'
    }
    const router = new TelegramRouter({
      stateStore: store,
      recentContext: new TelegramRecentContext(),
      getBot: () => bot,
      now: () => nowMs
    })
    const extId = `telegram:${BOT_ID}:500001:dm`
    const listeners = new Set<(e: ConversationEvent | ConversationSnapshot) => void>()
    const cancelSpy = vi.fn(async () => ({ outcome: 'accepted' as const }))
    const queued = new Set<string>()
    const cancelQueuedSpy = vi.fn(async (_h: unknown, _k: unknown, deliveryId: string) =>
      queued.delete(deliveryId) ? ('dropped' as const) : ('not_queued' as const)
    )
    let sendCount = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double for queued Stop test
    const seamStub = {
      receipts: { known: () => false },
      watch: (_h: unknown, cb: (e: ConversationEvent | ConversationSnapshot) => void) => {
        listeners.add(cb)
        return () => {
          listeners.delete(cb)
        }
      },
      linkedChat: () => ({ sessionId: 'sess-1', worktreeId: 'ws-scout' }),
      send: async (_h: unknown, _k: unknown, deliveryId: string) => {
        sendCount += 1
        if (sendCount >= 2) {
          queued.add(deliveryId)
        }
        return { outcome: 'accepted' as const }
      },
      start: async (_h: unknown, key: { source: 'telegram'; externalId: string }) => ({
        conversation: key,
        initial: { outcome: 'accepted' as const }
      }),
      cancel: cancelSpy,
      cancelQueued: cancelQueuedSpy
    } as unknown as ExternalConversationSeam

    const owed: JournalConnectorReplyRow[] = []
    const acked = new Set<string>()
    const journal: ConnectorReplyJournal = {
      read: async () => owed.filter((r) => !acked.has(r.deliveryId)),
      readOwed: async () => owed.filter((r) => !acked.has(r.deliveryId)),
      fillOutcomes: async () => true,
      sent: async (keys) => keys.forEach((k) => acked.add(k.deliveryId))
    }
    const bridge = new TelegramBridge({
      seam: () => seamStub,
      host: () => ({}),
      stateStore: store,
      getClient: (id) => (id === BOT_ID ? client : null),
      listConnectedBotIds: () => [BOT_ID],
      getBotForTelegramId: () => bot,
      replyJournal: () => journal,
      now: () => 1_770_000_000_000
    })

    const sendMsg = async (updateId: number, msgId: number, text: string) => {
      const routed = await router.routeUpdate(cred, {
        update_id: updateId,
        message: {
          message_id: msgId,
          chat: { id: 500001, type: 'private' },
          from: { id: 500001, is_bot: false, first_name: 'Maya' },
          date: 1_770_000_000,
          text
        }
      })
      if (routed.kind === 'message') {
        await bridge.dispatchInbound(routed)
      }
    }
    const stopTokenOf = (idx: number) => {
      const msg = fake.recordedCalls.filter((c) => c.method === 'sendMessage')[idx]
      const markup = msg?.body.reply_markup
      const kb =
        markup && typeof markup === 'object' && 'inline_keyboard' in markup
          ? markup.inline_keyboard
          : undefined
      const firstRow = Array.isArray(kb) ? kb[0] : undefined
      const firstBtn = Array.isArray(firstRow) ? firstRow[0] : undefined
      return firstBtn &&
        typeof firstBtn === 'object' &&
        'callback_data' in firstBtn &&
        typeof firstBtn.callback_data === 'string'
        ? firstBtn.callback_data
        : ''
    }

    // Turn A starts and binds its turnId; message B queues behind A; message C is not queued (already steered).
    await sendMsg(1, 101, 'run turn A')
    for (const listener of listeners) {
      listener({
        kind: 'turn-started',
        conversation: { source: 'telegram', externalId: extId },
        worktreeId: 'ws-scout',
        paneKey: 'pane-1',
        at: 1001,
        deliveryId: `tg:${BOT_ID}:500001:101`
      })
    }
    await sendMsg(2, 102, 'queued B')
    await sendMsg(3, 103, 'steered C')
    queued.delete(`tg:${BOT_ID}:500001:103`)

    // Tap Stop on queued B: drops only B, updates B's card (no Stop button), clears B's ack, keeps A running.
    const stopB = await router.routeUpdate(cred, {
      update_id: 4,
      callback_query: {
        id: 'cb-stop-b',
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        data: stopTokenOf(1)
      }
    })
    expect(stopB.kind).toBe('callback')
    if (stopB.kind === 'callback') {
      await bridge.handleCallback(stopB)
    }
    expect(cancelSpy).not.toHaveBeenCalled()
    expect(cancelQueuedSpy).toHaveBeenCalledWith(
      expect.anything(),
      { source: 'telegram', externalId: extId },
      `tg:${BOT_ID}:500001:102`
    )
    const edits = fake.recordedCalls.filter((c) => c.method === 'editMessageText')
    expect(edits).toHaveLength(1)
    expect(edits[0]?.body.text).toBe('Cancelled.')
    expect(edits[0]?.body.reply_markup).toBeUndefined()
    expect(
      fake.recordedCalls.some(
        (c) =>
          c.method === 'setMessageReaction' &&
          c.body.message_id === 102 &&
          Array.isArray(c.body.reaction) &&
          c.body.reaction.length === 0
      )
    ).toBe(true)

    // Draining B's withdrawn journal row must neither pop A's status card nor post a duplicate notice.
    owed.push({
      account: telegramReplyAccount(BOT_ID),
      deliveryId: `tg:${BOT_ID}:500001:102`,
      conversation: { source: 'telegram', externalId: extId },
      sessionId: 'sess-1',
      epoch: 'e-1',
      messageId: 'm-102',
      queued: false,
      fill: {
        answerDeliveryId: `tg:${BOT_ID}:500001:102`,
        outcome: 'withdrawn',
        filledAt: 1_770_000_000_000
      }
    })
    const sendsBeforeDrain = fake.recordedCalls.filter((c) => c.method === 'sendMessage').length
    const deletesBeforeDrain = fake.recordedCalls.filter((c) => c.method === 'deleteMessage').length
    await bridge.drainReplies(BOT_ID)
    expect(fake.recordedCalls.filter((c) => c.method === 'sendMessage').length).toBe(
      sendsBeforeDrain
    )
    expect(fake.recordedCalls.filter((c) => c.method === 'deleteMessage').length).toBe(
      deletesBeforeDrain
    )

    // Tap Stop on non-head C whose queue entry was already dispatched: still must NOT cancel Turn A.
    const stopC = await router.routeUpdate(cred, {
      update_id: 5,
      callback_query: {
        id: 'cb-stop-c',
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        data: stopTokenOf(2)
      }
    })
    if (stopC.kind === 'callback') {
      await bridge.handleCallback(stopC)
    }
    expect(cancelSpy).not.toHaveBeenCalled()
    expect(fake.recordedCalls.findLast((c) => c.method === 'editMessageText')?.body.text).toBe(
      'Already sent.'
    )

    // Turn A itself is still stoppable by its own bound turnId.
    const stopA = await router.routeUpdate(cred, {
      update_id: 6,
      callback_query: {
        id: 'cb-stop-a',
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        data: stopTokenOf(0)
      }
    })
    if (stopA.kind === 'callback') {
      await bridge.handleCallback(stopA)
    }
    expect(cancelSpy).toHaveBeenCalledTimes(1)
    expect(cancelSpy).toHaveBeenCalledWith(
      expect.anything(),
      { source: 'telegram', externalId: extId },
      'tg-stop:cb-stop-a',
      1001
    )
    bridge.stopWatching()
  })
})
