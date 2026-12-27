import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TelegramPollState } from '../../shared/connector-bot-telegram-contract'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramPollerManager, type TelegramPollerManagerOptions } from './telegram-poller'
import { TelegramStateStore } from './telegram-state-store'

const FAKE_TOKEN = ['100001001', `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const FIXED_DATE_SEC = 1_700_000_000

describe('TelegramPollerManager', () => {
  const dirs: string[] = []
  const servers: FakeTelegramServer[] = []
  const pollers: TelegramPollerManager[] = []

  function makePoller(options: TelegramPollerManagerOptions): TelegramPollerManager {
    const poller = new TelegramPollerManager(options)
    pollers.push(poller)
    return poller
  }

  afterEach(async () => {
    // A poller left running after a failed assertion would keep retrying a closed server.
    await Promise.all(pollers.splice(0).map((poller) => poller.stopAll()))
    while (servers.length > 0) {
      await servers.pop()!.close()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function makeStatePath(): string {
    const dir = mkdtempSync(join(tmpdir(), 'telegram-poller-'))
    dirs.push(dir)
    return join(dir, 'state.json')
  }

  it('delivers live blocking getUpdates, persists confirmed offset across restart, and handles 429 backoff', async () => {
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const baseUrl = await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: 100001001,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c_bot'
    })
    fake.injectNextError(FAKE_TOKEN, 'getUpdates', {
      status: 429,
      errorCode: 429,
      description: 'Too Many Requests: retry later',
      retryAfterSec: 0
    })

    const statePath = makeStatePath()
    const stateStore = new TelegramStateStore(statePath)
    await stateStore.load()
    const received: number[] = []
    const poller = makePoller({
      stateStore,
      pollTimeoutSec: 1,
      baseBackoffMs: 20,
      allowWhenSwitchOff: true,
      onUpdate: async (_target, update) => {
        received.push(update.update_id)
      }
    })

    poller.startBot({
      telegramBotId: '100001001',
      botId: 'bot-scout',
      botToken: FAKE_TOKEN,
      botUsername: 'scout_a8f29c_bot',
      apiBaseUrl: baseUrl
    })

    const id1 = fake.pushUpdate(FAKE_TOKEN, {
      message: {
        message_id: 10,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: FIXED_DATE_SEC,
        text: 'hello'
      }
    })
    await vi.waitFor(() => {
      expect(received).toContain(id1)
      expect(stateStore.getOffset('100001001')).toBe(id1 + 1)
    })
    expect(poller.getState('100001001')).toBe('connected')
    await poller.stopAll()

    // Restart with persisted state: id1 must NOT be redelivered, only id2.
    const reloaded = new TelegramStateStore(statePath)
    await reloaded.load()
    const receivedAfterRestart: number[] = []
    const poller2 = makePoller({
      stateStore: reloaded,
      pollTimeoutSec: 1,
      baseBackoffMs: 20,
      allowWhenSwitchOff: true,
      onUpdate: async (_target, update) => {
        receivedAfterRestart.push(update.update_id)
      }
    })
    poller2.startBot({
      telegramBotId: '100001001',
      botId: 'bot-scout',
      botToken: FAKE_TOKEN,
      botUsername: 'scout_a8f29c_bot',
      apiBaseUrl: baseUrl
    })
    const id2 = fake.pushUpdate(FAKE_TOKEN, {
      message: {
        message_id: 11,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: FIXED_DATE_SEC + 1,
        text: 'second'
      }
    })
    await vi.waitFor(() => {
      expect(receivedAfterRestart).toContain(id2)
    })
    expect(receivedAfterRestart).toEqual([id2])
    await poller2.stopAll()
  })

  it('starts from the saved offset, retries a throwing handler three times, then skips it', async () => {
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const baseUrl = await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: 100001001,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c_bot'
    })
    const statePath = makeStatePath()
    const alreadyHandled = fake.pushUpdate(FAKE_TOKEN, {
      message: {
        message_id: 19,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: FIXED_DATE_SEC,
        text: 'handled before restart'
      }
    })
    const saved = new TelegramStateStore(statePath)
    await saved.setOffset('100001001', alreadyHandled + 1)
    await saved.flush()
    // Not loaded yet: the poller must read the file before its first request.
    const stateStore = new TelegramStateStore(statePath)
    const handled: number[] = []
    let boomAttempts = 0
    const poller = makePoller({
      stateStore,
      pollTimeoutSec: 1,
      baseBackoffMs: 10,
      allowWhenSwitchOff: true,
      onUpdate: async (_target, update) => {
        if (update.message?.text === 'boom') {
          boomAttempts += 1
          throw new Error(`handler failed with ${FAKE_TOKEN}`)
        }
        handled.push(update.update_id)
      }
    })
    poller.startBot({
      telegramBotId: '100001001',
      botId: 'bot-scout',
      botToken: FAKE_TOKEN,
      botUsername: 'scout_a8f29c_bot',
      apiBaseUrl: baseUrl
    })
    fake.pushUpdate(FAKE_TOKEN, {
      message: {
        message_id: 20,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: FIXED_DATE_SEC,
        text: 'boom'
      }
    })
    const id2 = fake.pushUpdate(FAKE_TOKEN, {
      message: {
        message_id: 21,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: FIXED_DATE_SEC + 1,
        text: 'after-boom'
      }
    })
    await vi.waitFor(() => {
      expect(handled).toContain(id2)
    })
    expect(boomAttempts).toBe(3)
    expect(handled).toEqual([id2])
    expect(poller.getState('100001001')).toBe('connected')
    expect(poller.getDiagnostics('100001001').lastError).not.toContain(FAKE_TOKEN)
    await poller.stopAll()
  })

  it('halts polling on 409/401 and restarts a halted poller via startBot without stopBot', async () => {
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const baseUrl = await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: 100001001,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c_bot'
    })
    const stateStore = new TelegramStateStore(makeStatePath())
    const seenStates: TelegramPollState[] = []
    const poller = makePoller({
      stateStore,
      pollTimeoutSec: 1,
      baseBackoffMs: 10,
      allowWhenSwitchOff: true,
      onUpdate: async () => undefined,
      onStateChange: (_id, state) => seenStates.push(state)
    })

    const target = {
      telegramBotId: '100001001',
      botId: 'bot-scout',
      botToken: FAKE_TOKEN,
      botUsername: 'scout_a8f29c_bot',
      apiBaseUrl: baseUrl
    }
    fake.injectNextError(FAKE_TOKEN, 'getUpdates', {
      status: 409,
      errorCode: 409,
      description: 'Conflict: terminated by other getUpdates request'
    })
    poller.startBot(target)
    await vi.waitFor(() => {
      expect(poller.getState('100001001')).toBe('conflict')
    })
    expect(poller.getDiagnostics('100001001').apiErrors[0]?.kind).toBe('conflict')

    // Restarting directly with startBot (without stopBot) resumes polling.
    expect(poller.startBot(target)).toBe(true)
    fake.pushUpdate(FAKE_TOKEN, {
      message: {
        message_id: 30,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: FIXED_DATE_SEC,
        text: 'resumed'
      }
    })
    await vi.waitFor(() => {
      expect(poller.getState('100001001')).toBe('connected')
    })
    await poller.stopAll()

    fake.injectNextError(FAKE_TOKEN, 'getUpdates', {
      status: 401,
      errorCode: 401,
      description: 'Unauthorized'
    })
    poller.startBot(target)
    await vi.waitFor(() => {
      expect(poller.getState('100001001')).toBe('auth_error')
    })
    expect(seenStates).toContain('conflict')
    expect(seenStates).toContain('auth_error')
    await poller.stopAll()
  })

  it('reads on after Telegram restarts its update IDs lower, and keeps the new place across a restart', async () => {
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const apiBaseUrl = await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: 100001001,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c_bot'
    })
    const statePath = makeStatePath()
    const saved = new TelegramStateStore(statePath)
    await saved.setOffset('100001001', 879_582_700)
    await saved.flush()
    const push = (n: number) =>
      fake.pushUpdate(FAKE_TOKEN, {
        update_id: 30_739_880 + n,
        message: {
          message_id: 100 + n,
          chat: { id: 500001, type: 'private' },
          from: { id: 500001, is_bot: false, first_name: 'Maya' },
          date: FIXED_DATE_SEC,
          text: `m${n}`
        }
      })
    const handled: number[] = []
    const run = () => {
      const poller = makePoller({
        stateStore: new TelegramStateStore(statePath),
        pollTimeoutSec: 1,
        baseBackoffMs: 10,
        allowWhenSwitchOff: true,
        onUpdate: async (_target, update) => {
          handled.push(update.update_id)
        }
      })
      poller.startBot({
        telegramBotId: '100001001',
        botId: 'bot-scout',
        botToken: FAKE_TOKEN,
        botUsername: 'scout_a8f29c_bot',
        apiBaseUrl
      })
      return poller
    }

    const ids = Array.from({ length: 106 }, (_, n) => push(n))
    const first = run()
    await vi.waitFor(() => expect(handled).toContain(ids.at(-1)), { timeout: 3_000 })
    await first.stopAll()
    ids.push(push(106))
    run()
    await vi.waitFor(() => expect(handled).toContain(ids.at(-1)), { timeout: 3_000 })
    expect(handled).toEqual(ids)
  })

  it('advances offset past updates handled while an earlier album was still open', async () => {
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const apiBaseUrl = await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: 100001001,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c_bot'
    })
    const stateStore = new TelegramStateStore(makeStatePath())
    await stateStore.load()

    const albumId = fake.pushUpdate(FAKE_TOKEN, {
      message: {
        message_id: 200,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: FIXED_DATE_SEC,
        media_group_id: 'album-1',
        photo: [{ file_id: 'p1', file_unique_id: 'u1', width: 100, height: 100 }]
      }
    })
    const laterId = fake.pushUpdate(FAKE_TOKEN, {
      message: {
        message_id: 201,
        chat: { id: 500002, type: 'private' },
        from: { id: 500002, is_bot: false, first_name: 'Alex' },
        date: FIXED_DATE_SEC,
        text: 'hello while album waits'
      }
    })

    const handled: number[] = []
    const poller = makePoller({
      stateStore,
      pollTimeoutSec: 1,
      baseBackoffMs: 10,
      allowWhenSwitchOff: true,
      onUpdate: async (_target, update) => {
        handled.push(update.update_id)
      }
    })
    poller.startBot({
      telegramBotId: '100001001',
      botId: 'bot-scout',
      botToken: FAKE_TOKEN,
      botUsername: 'scout_a8f29c_bot',
      apiBaseUrl
    })

    await vi.waitFor(
      () => {
        expect(handled).toContain(albumId)
        expect(handled).toContain(laterId)
        expect(stateStore.getOffset('100001001')).toBe(laterId + 1)
      },
      { timeout: 5_000 }
    )
    // Wait one more poll cycle to ensure `laterId` is never re-delivered.
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(handled).toEqual([laterId, albumId])
  })

  it('does not skip a message held behind an album when a fast retry poll returns only the album', async () => {
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const apiBaseUrl = await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: 100001001,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c_bot'
    })
    const stateStore = new TelegramStateStore(makeStatePath())
    await stateStore.load()

    const albumId = fake.pushUpdate(FAKE_TOKEN, {
      message: {
        message_id: 301,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: FIXED_DATE_SEC,
        media_group_id: 'album-fast-retry',
        photo: [{ file_id: 'p1', file_unique_id: 'u1', width: 100, height: 100 }]
      }
    })
    const heldId = fake.pushUpdate(FAKE_TOKEN, {
      message: {
        message_id: 302,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: FIXED_DATE_SEC,
        text: 'held behind album in same chat'
      }
    })
    const otherChatOkId = fake.pushUpdate(FAKE_TOKEN, {
      message: {
        message_id: 303,
        chat: { id: 500002, type: 'private' },
        from: { id: 500002, is_bot: false, first_name: 'Alex' },
        date: FIXED_DATE_SEC,
        text: 'handled immediately'
      }
    })
    const otherChatFailOnceId = fake.pushUpdate(FAKE_TOKEN, {
      message: {
        message_id: 304,
        chat: { id: 500002, type: 'private' },
        from: { id: 500002, is_bot: false, first_name: 'Alex' },
        date: FIXED_DATE_SEC,
        text: 'fails once then succeeds'
      }
    })

    let failOnce = true
    const handled: number[] = []
    const poller = makePoller({
      stateStore,
      pollTimeoutSec: 1,
      baseBackoffMs: 10,
      allowWhenSwitchOff: true,
      onUpdate: async (_target, update) => {
        if (update.update_id === otherChatFailOnceId && failOnce) {
          failOnce = false
          throw new Error('transient')
        }
        handled.push(update.update_id)
      }
    })
    poller.startBot({
      telegramBotId: '100001001',
      botId: 'bot-scout',
      botToken: FAKE_TOKEN,
      botUsername: 'scout_a8f29c_bot',
      apiBaseUrl
    })

    await vi.waitFor(
      () => {
        expect(handled).toContain(albumId)
        expect(handled).toContain(heldId)
        expect(handled).toContain(otherChatOkId)
        expect(handled).toContain(otherChatFailOnceId)
        expect(stateStore.getOffset('100001001')).toBe(otherChatFailOnceId + 1)
      },
      { timeout: 5_000 }
    )
    expect(new Set(handled).size).toBe(4)
  })
})
