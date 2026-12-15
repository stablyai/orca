import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import {
  telegramConversationExternalId,
  type TelegramConversationTarget
} from './telegram-addressing'
import { TelegramBotApiClient } from './telegram-bot-api'
import { createTelegramTurnUi } from './telegram-bridge-slots'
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
    expect(slot.meta.statusMessageId).toBe(statusMessageId)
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
})
