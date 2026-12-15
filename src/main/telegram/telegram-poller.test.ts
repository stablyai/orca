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

  it('refuses to start polling when telegram-switch is explicitly turned OFF', async () => {
    const stateStore = new TelegramStateStore(makeStatePath())
    const poller = makePoller({
      stateStore,
      onUpdate: async () => undefined
    })
    const prev = process.env.ORCA_TELEGRAM_CONNECTOR
    process.env.ORCA_TELEGRAM_CONNECTOR = '0'
    try {
      expect(
        poller.startBot({
          telegramBotId: '100001001',
          botId: 'bot-scout',
          botToken: FAKE_TOKEN,
          botUsername: 'scout_a8f29c_bot'
        })
      ).toBe(false)
    } finally {
      if (prev !== undefined) {
        process.env.ORCA_TELEGRAM_CONNECTOR = prev
      } else {
        delete process.env.ORCA_TELEGRAM_CONNECTOR
      }
    }
  })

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

  it('transitions to reconnecting only after having connected and a retry also fails (not on a single 429 or pre-connect blip)', async () => {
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

    // Pre-connect 429 must not report reconnecting.
    fake.injectNextError(FAKE_TOKEN, 'getUpdates', {
      status: 429,
      errorCode: 429,
      description: 'Too Many Requests',
      retryAfterSec: 0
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
        message_id: 39,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: FIXED_DATE_SEC,
        text: 'initial-connect'
      }
    })
    await vi.waitFor(() => expect(poller.getState('100001001')).toBe('connected'), {
      timeout: 3_000
    })
    expect(seenStates).not.toContain('reconnecting')

    // A single 429 after connect must not report reconnecting.
    fake.injectNextError(FAKE_TOKEN, 'getUpdates', {
      status: 429,
      errorCode: 429,
      description: 'Too Many Requests',
      retryAfterSec: 0
    })
    const after429Id = fake.pushUpdate(FAKE_TOKEN, {
      message: {
        message_id: 40,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: FIXED_DATE_SEC,
        text: 'after-single-429'
      }
    })
    await vi.waitFor(() => expect(stateStore.getOffset('100001001')).toBe(after429Id + 1), {
      timeout: 3_000
    })
    expect(seenStates).not.toContain('reconnecting')

    // Two consecutive transient failures after connect DO report reconnecting, then clear on recovery.
    fake.injectNextError(FAKE_TOKEN, 'getUpdates', {
      status: 503,
      errorCode: 503,
      description: 'Service Unavailable'
    })
    fake.injectNextError(FAKE_TOKEN, 'getUpdates', {
      status: 503,
      errorCode: 503,
      description: 'Service Unavailable'
    })
    fake.pushUpdate(FAKE_TOKEN, {
      message: {
        message_id: 41,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: FIXED_DATE_SEC,
        text: 'after-503-recovery'
      }
    })
    await vi.waitFor(() => expect(seenStates).toContain('reconnecting'), { timeout: 3_000 })
    await vi.waitFor(() => expect(poller.getState('100001001')).toBe('connected'), {
      timeout: 3_000
    })
    expect(seenStates.at(-1)).toBe('connected')
    await poller.stopAll()
  })

  it('waits the base backoff delay (not doubled) on a network error right after a 429', async () => {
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
    const baseBackoffMs = 63
    const poller = makePoller({
      stateStore,
      pollTimeoutSec: 1,
      baseBackoffMs,
      maxBackoffMs: 500,
      allowWhenSwitchOff: true,
      onUpdate: async () => undefined,
      onStateChange: (_id, state) => seenStates.push(state)
    })

    poller.startBot({
      telegramBotId: '100001001',
      botId: 'bot-scout',
      botToken: FAKE_TOKEN,
      botUsername: 'scout_a8f29c_bot',
      apiBaseUrl: baseUrl
    })
    const initId = fake.pushUpdate(FAKE_TOKEN, {
      message: {
        message_id: 50,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: FIXED_DATE_SEC,
        text: 'connected'
      }
    })
    await vi.waitFor(() => expect(stateStore.getOffset('100001001')).toBe(initId + 1), {
      timeout: 3_000
    })

    const realFetch = globalThis.fetch
    let failNextWithNetworkError = false
    let recoveryId: number | undefined
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (failNextWithNetworkError) {
        failNextWithNetworkError = false
        recoveryId = fake.pushUpdate(FAKE_TOKEN, {
          message: {
            message_id: 51,
            chat: { id: 500001, type: 'private' },
            from: { id: 500001, is_bot: false, first_name: 'Maya' },
            date: FIXED_DATE_SEC + 1,
            text: 'recovered'
          }
        })
        throw new TypeError('fetch failed')
      }
      const res = await realFetch(input, init)
      if (res.status === 429) {
        failNextWithNetworkError = true
      }
      return res
    })

    try {
      fake.injectNextError(FAKE_TOKEN, 'getUpdates', {
        status: 429,
        errorCode: 429,
        description: 'Too Many Requests',
        retryAfterSec: 0
      })
      await vi.waitFor(
        () => {
          expect(recoveryId).toBeDefined()
          expect(stateStore.getOffset('100001001')).toBe(recoveryId! + 1)
          expect(poller.getState('100001001')).toBe('connected')
        },
        { timeout: 3_000 }
      )
      const scheduledDelays = setTimeoutSpy.mock.calls.map((call) => call[1])
      expect(seenStates).toContain('reconnecting')
      expect(scheduledDelays).toContain(baseBackoffMs)
      expect(scheduledDelays).not.toContain(baseBackoffMs * 2)
    } finally {
      fetchSpy.mockRestore()
      setTimeoutSpy.mockRestore()
      await poller.stopAll()
    }
  })

  it('clears lastError on the next good poll after a single failure while staying connected', async () => {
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
    const poller = makePoller({
      stateStore,
      pollTimeoutSec: 1,
      baseBackoffMs: 10,
      allowWhenSwitchOff: true,
      onUpdate: async () => undefined
    })

    poller.startBot({
      telegramBotId: '100001001',
      botId: 'bot-scout',
      botToken: FAKE_TOKEN,
      botUsername: 'scout_a8f29c_bot',
      apiBaseUrl: baseUrl
    })
    const initId = fake.pushUpdate(FAKE_TOKEN, {
      message: {
        message_id: 60,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: FIXED_DATE_SEC,
        text: 'connected'
      }
    })
    await vi.waitFor(() => expect(stateStore.getOffset('100001001')).toBe(initId + 1), {
      timeout: 3_000
    })

    fake.injectNextError(FAKE_TOKEN, 'getUpdates', {
      status: 503,
      errorCode: 503,
      description: 'Service Unavailable'
    })
    await vi.waitFor(
      () => expect(poller.getDiagnostics('100001001').lastError).toBe('Service Unavailable'),
      { timeout: 3_000 }
    )
    expect(poller.getState('100001001')).toBe('connected')

    const recoveredId = fake.pushUpdate(FAKE_TOKEN, {
      message: {
        message_id: 61,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: FIXED_DATE_SEC + 1,
        text: 'after-single-503'
      }
    })
    await vi.waitFor(() => expect(stateStore.getOffset('100001001')).toBe(recoveredId + 1), {
      timeout: 3_000
    })
    expect(poller.getState('100001001')).toBe('connected')
    expect(poller.getDiagnostics('100001001').lastError).toBeUndefined()
    await poller.stopAll()
  })
})
