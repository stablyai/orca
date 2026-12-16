import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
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
import { TelegramTurnSlots } from './telegram-bridge-slots'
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
    const slots = new TelegramTurnSlots(stateStore, () => 1_000)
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

    const opening = slots.open(client, TARGET, EXTERNAL_ID, 10)
    expect(sendChatAction).toHaveBeenCalledTimes(1)
    slots.clearBot(BOT_ID)
    const slot = await opening

    expect(slot.active).toBe(false)
    expect(slot.typingTimer).toBeUndefined()
    expect(slots.turns.size).toBe(0)
    expect(slots.stopIndex.size).toBe(0)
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
      slots.clearBot(BOT_ID)
      return message
    })

    const slot = await slots.open(client, TARGET, EXTERNAL_ID, 10)

    expect(slot.active).toBe(false)
    expect(slot.statusMessageId).toBe(statusMessageId)
    expect(slots.turns.size).toBe(0)
    expect(slots.stopIndex.size).toBe(0)
    expect(addMessageToThread).not.toHaveBeenCalled()
    expect(deleteMessage).toHaveBeenCalledWith({ chatId: 100, messageId: statusMessageId })

    await vi.advanceTimersByTimeAsync(20_000)
    expect(sendChatAction).toHaveBeenCalledTimes(1)
  })

  it('does not cancel another bot opening slot when clearBot targets a different bot', async () => {
    const { client, slots, deleteMessage } = await createHarness()

    const opening = slots.open(client, TARGET, EXTERNAL_ID, 10)
    slots.clearBot('200002002')
    const slot = await opening

    expect(slot.active).toBe(true)
    expect(slots.turns.get(EXTERNAL_ID)).toEqual([slot])
    expect(slots.stopIndex.get(slot.shortTurnId)).toBe(EXTERNAL_ID)
    expect(deleteMessage).not.toHaveBeenCalled()

    slots.clearBot()
  })

  it('retires the slot if addMessageToThread throws during open', async () => {
    const { client, slots, sendChatAction, deleteMessage, addMessageToThread } =
      await createHarness()
    const sendMessage = vi.spyOn(client, 'sendMessage')
    addMessageToThread.mockRejectedValue(new Error('disk full'))

    await expect(slots.open(client, TARGET, EXTERNAL_ID, 10)).rejects.toThrow('disk full')
    expect(slots.turns.size).toBe(0)
    expect(slots.stopIndex.size).toBe(0)
    const status = await sendMessage.mock.results[0]!.value
    expect(deleteMessage).toHaveBeenCalledWith({ chatId: 100, messageId: status.message_id })

    await vi.advanceTimersByTimeAsync(20_000)
    expect(sendChatAction).toHaveBeenCalledTimes(1)
  })

  it('closes slots on unlink, stops typing on seam abort, ends lost turns via liveness, and sweeps pre-restart status messages', async () => {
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

    let watchListener: ((e: ConversationEvent | ConversationSnapshot) => void) | null = null
    let linkedSession: string | null = 'sess-1'
    let working = true
    let ownedTurn = true
    let abort = new AbortController()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow chat host double for liveness test
    const chatHost = {
      current: () => ({
        deps: {
          store: {
            getConversation: (id: string) => (id === linkedSession ? { currentFence: 1 } : null)
          }
        },
        publishedWork: (id: string) =>
          id === linkedSession ? { working, actionablePrompts: [] } : undefined
      })
    } as unknown as ConversationChatHost
    const makeSeam = () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double for liveness test
      ({
        signal: abort.signal,
        receipts: { known: () => false },
        watch: (_h: unknown, cb: (e: ConversationEvent | ConversationSnapshot) => void) => {
          watchListener = cb
          return () => {
            watchListener = null
          }
        },
        linkedChat: () =>
          linkedSession ? { sessionId: linkedSession, worktreeId: 'ws-scout' } : null,
        conversationTurn: () => ownedTurn,
        send: async () => ({ outcome: 'accepted' as const }),
        start: async (_h: unknown, key: { source: 'telegram'; externalId: string }) => ({
          conversation: key,
          initial: { outcome: 'accepted' as const }
        })
      }) as unknown as ExternalConversationSeam

    const makeBridge = (store: TelegramStateStore) =>
      new TelegramBridge({
        seam: makeSeam,
        host: () => ({ chat: chatHost }),
        stateStore: store,
        getClient: (id) => (id === BOT_ID ? client : null),
        listConnectedBotIds: () => [BOT_ID],
        getBotForTelegramId: () => bot,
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

    // 1. Lost turn (e.g. closed mid-turn without turn-ended): stays alive while working, closes after 2 idle ticks.
    await sendDm(bridge, 1, 10, 'lost turn')
    const typingWhileWorking = typings()
    await vi.advanceTimersByTimeAsync(10_000)
    await vi.waitFor(() => expect(typings()).toBeGreaterThan(typingWhileWorking))
    expect(deletes()).toHaveLength(0)

    working = false
    ownedTurn = false
    // 1st idle tick does not close prematurely (grace tick against async turn-ended reads).
    await vi.advanceTimersByTimeAsync(4_600)
    expect(deletes()).toHaveLength(0)
    // 2nd consecutive idle tick closes the lost slot, deletes Working on it, clears 👀, and stops typing.
    await vi.advanceTimersByTimeAsync(4_600)
    await vi.waitFor(() => expect(deletes()).toHaveLength(1))
    await vi.waitFor(() => expect(clears(10)).toHaveLength(1))
    const typingAfterIdleClose = typings()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(typings()).toBe(typingAfterIdleClose)

    // 2. Unlinked event closes open slot immediately (stops typing, deletes status, clears 👀).
    working = true
    ownedTurn = true
    await sendDm(bridge, 2, 11, 'unlink mid turn')
    watchListener!({
      kind: 'unlinked',
      conversation: { source: 'telegram', externalId: `telegram:${BOT_ID}:500001:dm` },
      worktreeId: 'ws-scout',
      paneKey: 'pane-1'
    })
    await vi.waitFor(() => expect(deletes()).toHaveLength(2))
    await vi.waitFor(() => expect(clears(11)).toHaveLength(1))
    const typingAfterUnlink = typings()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(typings()).toBe(typingAfterUnlink)

    // 3. Silently unlinked conversation (linkedChat becomes null) closes on the next tick and clears 👀.
    await sendDm(bridge, 3, 12, 'silently unlinked')
    linkedSession = null
    await vi.advanceTimersByTimeAsync(4_600)
    await vi.waitFor(() => expect(deletes()).toHaveLength(3))
    await vi.waitFor(() => expect(clears(12)).toHaveLength(1))
    linkedSession = 'sess-1'

    // 4. Seam abort (connectors_disabled) stops typing immediately without leaking timers.
    await sendDm(bridge, 4, 13, 'abort mid turn')
    abort.abort('connectors_disabled')
    const typingAfterAbort = typings()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(typings()).toBe(typingAfterAbort)
    expect(watchListener).toBeNull()

    // 5. Restart: pre-restart Working on it message is persisted, typing stops on shutdown,
    // and the restarted bridge sweeps it cleanly (retrying after a transient 502).
    abort = new AbortController()
    const preRestart = makeBridge(stateStore)
    await sendDm(preRestart, 5, 14, 'cut by restart')
    const pendingBefore = stateStore.listPendingStatusMessages(BOT_ID)
    expect(pendingBefore.length).toBeGreaterThanOrEqual(1)
    preRestart.stopWatching()
    await stateStore.flush()
    const typingAfterStop = typings()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(typings()).toBe(typingAfterStop)

    const restartedStore = new TelegramStateStore(statePath)
    await restartedStore.load()
    const restarted = makeBridge(restartedStore)
    const deletesBeforeRestart = deletes().length
    fake.injectNextError(FAKE_TOKEN, 'deleteMessage', {
      status: 502,
      errorCode: 502,
      description: 'Bad Gateway'
    })
    await restarted.drainReplies(BOT_ID)
    // Transient 502 keeps the failed entry pending until the next drain succeeds.
    expect(restartedStore.listPendingStatusMessages(BOT_ID).length).toBeGreaterThanOrEqual(1)
    await restarted.drainReplies(BOT_ID)
    expect(deletes().length).toBeGreaterThan(deletesBeforeRestart)
    expect(restartedStore.listPendingStatusMessages(BOT_ID)).toEqual([])
    const deletesAfterSweep = deletes().length
    await restarted.drainReplies(BOT_ID)
    expect(deletes()).toHaveLength(deletesAfterSweep)
    restarted.stopWatching()
  })
})
