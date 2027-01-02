import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TelegramPollState } from '#shared/connector-bot-telegram-contract'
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
    vi.useRealTimers()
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
      maxBackoffMs: 20,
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
    for (let i = 0; i < 4; i += 1) {
      fake.injectNextError(FAKE_TOKEN, 'getUpdates', {
        status: 409,
        errorCode: 409,
        description: 'Conflict: terminated by other getUpdates request'
      })
    }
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

  it('recovers from a single transient 409 instead of latching conflict', async () => {
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const baseUrl = await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: 100001001,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c_bot'
    })
    const handled: string[] = []
    const poller = makePoller({
      stateStore: new TelegramStateStore(makeStatePath()),
      pollTimeoutSec: 1,
      baseBackoffMs: 10,
      maxBackoffMs: 20,
      allowWhenSwitchOff: true,
      onUpdate: async (_target, update) => {
        handled.push(update.message?.text ?? '')
      }
    })
    fake.injectNextError(FAKE_TOKEN, 'getUpdates', {
      status: 409,
      errorCode: 409,
      description: 'Conflict: terminated by other getUpdates request'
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
        message_id: 31,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: FIXED_DATE_SEC,
        text: 'after conflict'
      }
    })
    await vi.waitFor(() => {
      expect(handled).toEqual(['after conflict'])
      expect(poller.getState('100001001')).toBe('connected')
    })
    await poller.stopAll()
  })

  it('forgets 409s from before a sleep or a clock set back', async () => {
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const apiBaseUrl = await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: 100001001,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c_bot'
    })
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-01T12:00:00Z') })
    const handled: number[] = []
    const poller = makePoller({
      stateStore: new TelegramStateStore(makeStatePath()),
      pollTimeoutSec: 1,
      maxBackoffMs: 10,
      allowWhenSwitchOff: true,
      onUpdate: async (_target, update) => void handled.push(update.update_id)
    })
    poller.startBot({
      telegramBotId: '100001001',
      botId: 'bot-scout',
      botToken: FAKE_TOKEN,
      botUsername: 'scout_a8f29c_bot',
      apiBaseUrl
    })
    const threeConflictsThenMessage = async (messageId: number) => {
      for (let i = 0; i < 3; i += 1) {
        fake.injectNextError(FAKE_TOKEN, 'getUpdates', {
          status: 409,
          errorCode: 409,
          description: 'Conflict: terminated by other getUpdates request'
        })
      }
      const before = poller.getDiagnostics('100001001').apiErrors.length
      const message = (id: number) => ({
        message_id: id,
        chat: { id: 500001, type: 'private' as const },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: FIXED_DATE_SEC,
        text: 'hello'
      })
      // The first message ends the poll already held, so the next ones meet the 409s.
      fake.pushUpdate(FAKE_TOKEN, { message: message(messageId) })
      await vi.waitFor(
        () => expect(poller.getDiagnostics('100001001').apiErrors).toHaveLength(before + 3),
        { timeout: 3_000 }
      )
      const last = fake.pushUpdate(FAKE_TOKEN, { message: message(messageId + 1) })
      await vi.waitFor(() => expect(handled).toContain(last), { timeout: 3_000 })
      expect(poller.getState('100001001')).toBe('connected')
    }

    await threeConflictsThenMessage(60)
    vi.setSystemTime(new Date('2027-01-01T17:00:00Z'))
    await threeConflictsThenMessage(62)
    vi.setSystemTime(new Date('2027-01-01T09:00:00Z'))
    await threeConflictsThenMessage(64)
  })

  // Longer timeout: up to 7 real retry waits before one stops, slow on a busy CI machine.
  it('leaves one of two pollers listening, although polls succeed between the 409s', async () => {
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const apiBaseUrl = await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: 100001001,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c_bot'
    })
    let messageId = 40
    const sent: number[] = []
    const say = () => {
      const id = fake.pushUpdate(FAKE_TOKEN, {
        message: {
          message_id: messageId++,
          chat: { id: 500001, type: 'private' },
          from: { id: 500001, is_bot: false, first_name: 'Maya' },
          date: FIXED_DATE_SEC,
          text: 'hello'
        }
      })
      sent.push(id)
      return id
    }
    const startPoller = () => {
      const handled: number[] = []
      const poller = makePoller({
        stateStore: new TelegramStateStore(makeStatePath()),
        pollTimeoutSec: 1,
        maxBackoffMs: 100,
        allowWhenSwitchOff: true,
        onUpdate: async (_target, update) => void handled.push(update.update_id),
        // The poller that took over gets a message, so each turn has a successful poll.
        onStateChange: (_id, state) => void (state === 'reconnecting' && say())
      })
      poller.startBot({
        telegramBotId: '100001001',
        botId: 'bot-scout',
        botToken: FAKE_TOKEN,
        botUsername: 'scout_a8f29c_bot',
        apiBaseUrl
      })
      return { handled, state: () => poller.getState('100001001') }
    }
    const pair = [startPoller(), startPoller()]
    await vi.waitFor(() => expect(pair.map((p) => p.state())).toContain('conflict'), {
      timeout: 10_000
    })
    const left = pair.filter((p) => p.state() !== 'conflict')
    expect(left).toHaveLength(1)
    const after = say()
    await vi.waitFor(() => expect(left[0]!.handled).toContain(after), { timeout: 5_000 })
    expect(left[0]!.state()).toBe('connected')
    expect(new Set(pair.flatMap((p) => p.handled))).toEqual(new Set(sent))
  }, 20_000)
})
