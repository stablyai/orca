// A bot connected with a pasted @BotFather token answers no one until its pair code claims it.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import {
  BOT_TELEGRAM_TOKEN_IN_USE,
  BOT_TELEGRAM_TOKEN_REJECTED
} from '../../shared/connector-bot-telegram-contract'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramClaimCodes, TELEGRAM_CLAIM_CODE_TTL_MS } from './telegram-claim-codes'
import { TelegramCredentialStore } from './telegram-credential-store'
import { TelegramHostService } from './telegram-host-service'
import { connectTelegramWithToken, telegramClaimState } from './telegram-token-connect'
import { TelegramStateStore } from './telegram-state-store'

const NOW_MS = 1_700_000_000_000
const NOW_SEC = Math.floor(NOW_MS / 1000)
const TOKEN = ['800303', `TEST_ONLY_wren_${'y'.repeat(24)}`].join(':')
const WREN_INFO = {
  id: 800303,
  is_bot: true,
  first_name: 'Wren',
  username: 'wren_test_bot',
  can_join_groups: true,
  can_read_all_group_messages: true,
  supports_inline_queries: false
}

function makeBot(): Bot {
  return BotSchema.parse({
    id: 'bot-wren',
    name: 'Wren',
    hostId: 'local',
    folder: 'wren',
    folderWorkspaceId: 'ws-bot-wren',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    createdAt: NOW_MS,
    updatedAt: NOW_MS
  })
}

describe('connect Telegram with a pasted token', () => {
  let dir = ''
  let fake: FakeTelegramServer
  let host: TelegramHostService
  let bots: Bot[]
  let turns: { asker: string; prompt: string }[]
  let logged: string[]
  let nextUpdate = 1
  let failRecordWrites = 0
  let pendingSettings: Promise<unknown>[]
  let trackedFetch: typeof fetch

  const updateBot = async (id: string, updater: (saved: Bot) => Partial<Bot>) => {
    if (failRecordWrites > 0) {
      failRecordWrites -= 1
      throw new Error('bot home unreadable')
    }
    bots = bots.map((b) => (b.id === id ? { ...b, ...updater(b) } : b))
  }
  const dm = (fromId: number, name: string, text: string, threadId?: number) => {
    const id = nextUpdate++
    fake.pushUpdate(TOKEN, {
      update_id: id,
      message: {
        message_id: id,
        ...(threadId !== undefined ? { message_thread_id: threadId, is_topic_message: true } : {}),
        date: NOW_SEC,
        chat: { id: fromId, type: 'private' },
        from: { id: fromId, is_bot: false, first_name: name },
        text
      }
    })
    return id
  }
  const handled = (updateId: number) =>
    vi.waitFor(
      () =>
        expect(
          fake.recordedCalls.some(
            (c) => c.method === 'getUpdates' && Number(c.body.offset) > updateId
          )
        ).toBe(true),
      { timeout: 5000 }
    )
  const sentTexts = () =>
    fake.recordedCalls.filter((c) => c.method === 'sendMessage').map((c) => String(c.body.text))
  const connect = () =>
    connectTelegramWithToken({
      host,
      updateBot,
      bot: bots[0],
      token: TOKEN,
      apiBaseUrl: fake.baseUrl
    })

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'topo-tg-token-'))
    fake = new FakeTelegramServer()
    await fake.start()
    bots = [makeBot()]
    turns = []
    logged = []
    nextUpdate = 1
    failRecordWrites = 0
    pendingSettings = []
    trackedFetch = (input, init) => {
      const p = fetch(input, init)
      if (String(input).includes('/setMySettings')) {
        pendingSettings.push(p)
      }
      return p
    }
    for (const level of ['log', 'warn', 'error', 'info'] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(' '))
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal seam stub recording agent turns
    const seam = {
      receipts: { known: () => false },
      watch: () => () => undefined,
      linkedChat: () => null,
      start: vi.fn(
        async (
          _h: unknown,
          key: unknown,
          _d: string,
          o: { prompt: string; asker: { userId: string } }
        ) => {
          turns.push({ asker: o.asker.userId, prompt: o.prompt })
          return { conversation: key, initial: { outcome: 'accepted' as const } }
        }
      ),
      send: vi.fn(async () => ({ outcome: 'accepted' as const })),
      answer: vi.fn(async () => ({ outcome: 'accepted' as const })),
      cancel: vi.fn(async () => ({ outcome: 'accepted' as const }))
    } as unknown as ExternalConversationSeam
    host = new TelegramHostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => seam,
      host: () => ({}),
      replyJournal: () => null,
      updateBot,
      credentialStore: new TelegramCredentialStore(join(dir, 'bots.enc')),
      stateStore: new TelegramStateStore(join(dir, 'state.json')),
      isEnabled: () => true,
      apiBaseUrl: fake.baseUrl,
      fetchFn: trackedFetch,
      now: () => NOW_MS
    })
    await host.start()
  })

  afterEach(async () => {
    host.stop()
    await host.poller.stopAll()
    await host.stateStore.flush().catch(() => undefined)
    await fake.close()
    await rm(dir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('polls at once, answers no one, and makes the sender of the code the only one who can ask', async () => {
    fake.registerBot(TOKEN, WREN_INFO)
    const res = await connect()
    if (!res.ok || res.value.status !== 'pending') {
      throw new Error('expected the bot to wait for its pair code')
    }
    const code = res.value.code
    expect(code).toMatch(/^pair \d{6}$/)
    await vi.waitFor(() => {
      expect(
        fake.recordedCalls.filter((c) => c.token === TOKEN && c.method === 'setMySettings')
      ).toEqual([
        {
          token: TOKEN,
          method: 'setMySettings',
          body: {
            can_read_all_group_messages: true,
            has_topics_enabled: true,
            allows_users_to_create_topics: true,
            has_topic_sidebar: true
          }
        }
      ])
    })
    expect(bots[0].telegramBots?.[0]).toMatchObject({ telegramBotId: '800303' })
    expect(bots[0].telegramBots?.[0].ownerTelegramUserId).toBeUndefined()

    await handled(dm(6001, 'Stranger', 'hello, run the deploy'))
    await handled(dm(6001, 'Stranger', 'pair 000000'))
    expect(turns).toEqual([])
    expect(sentTexts()).toEqual([])

    await handled(dm(7001, 'Ada', code, 42))
    expect(telegramClaimState(host, '800303')).toMatchObject({
      ok: true,
      value: { status: 'claimed', bot: { ownerTelegramUserId: '7001', ownerName: 'Ada' } }
    })
    expect(bots[0].telegramBots?.[0]).toMatchObject({
      ownerTelegramUserId: '7001',
      ownerName: 'Ada'
    })
    expect(bots[0].members).toEqual([])
    expect(sentTexts()).toEqual(['Hi Ada! Send me a message anytime to ask Wren.'])
    expect(fake.recordedCalls.find((c) => c.method === 'sendMessage')?.body.message_thread_id).toBe(
      42
    )

    // The same code again, from someone else, claims nothing.
    await handled(dm(6001, 'Stranger', code))
    await handled(dm(6001, 'Stranger', 'summarize today'))
    await handled(dm(7001, 'Ada', 'summarize today'))
    await vi.waitFor(() => expect(turns.map((t) => t.asker)).toEqual(['7001']))

    const everything = [JSON.stringify(res), JSON.stringify(host.listBotStatuses()), ...logged]
    expect(everything.join('\n')).not.toContain(TOKEN.split(':')[1])
  })

  it('leaves the bot unclaimed with a new code when the owner cannot be saved on the bot', async () => {
    fake.registerBot(TOKEN, WREN_INFO)
    const first = await connect()
    if (!first.ok || first.value.status !== 'pending') {
      throw new Error('expected the bot to wait for its pair code')
    }
    failRecordWrites = 1
    await handled(dm(7001, 'Ada', first.value.code))
    const after = telegramClaimState(host, '800303')
    if (!after.ok || after.value.status !== 'pending') {
      throw new Error('expected the bot to stay unclaimed')
    }
    expect(after.value.code).not.toBe(first.value.code)
    expect(bots[0].telegramBots?.[0].ownerTelegramUserId).toBeUndefined()

    await handled(dm(7001, 'Ada', after.value.code))
    expect(telegramClaimState(host, '800303')).toMatchObject({ value: { status: 'claimed' } })
    expect(bots[0].telegramBots?.[0].ownerTelegramUserId).toBe('7001')
  })

  it('does not bring a disconnected bot back when a claim finishes during the disconnect', async () => {
    fake.registerBot(TOKEN, WREN_INFO)
    const res = await connect()
    if (!res.ok || res.value.status !== 'pending') {
      throw new Error('expected the bot to wait for its pair code')
    }
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const save = host.credentialStore.updateBot.bind(host.credentialStore)
    const slow = vi.spyOn(host.credentialStore, 'updateBot').mockImplementation(async (...args) => {
      await gate
      return save(...args)
    })
    dm(7001, 'Ada', res.value.code)
    await vi.waitFor(() => expect(slow).toHaveBeenCalled(), { timeout: 5000 })
    const detaching = host.detachBot('800303')
    release()
    await detaching
    expect(host.getCredential('800303')).toBeNull()
    expect(telegramClaimState(host, '800303')).toEqual({ ok: false, error: 'not_connected' })
  })

  it('shows a rejected token and a bot that delivers elsewhere as their own errors', async () => {
    expect(await connect()).toEqual({ ok: false, error: BOT_TELEGRAM_TOKEN_REJECTED })
    fake.registerBot(TOKEN, WREN_INFO)
    fake.setWebhookUrl(TOKEN, 'https://example.test/hook')
    expect(await connect()).toEqual({ ok: false, error: BOT_TELEGRAM_TOKEN_IN_USE })
    expect(host.listBotStatuses()).toEqual([])
    expect(bots[0].telegramBots ?? []).toEqual([])
    expect(logged.join('\n')).not.toContain(TOKEN.split(':')[1])
  })

  it('keeps live token connect behavior unchanged when records mention a bot absent from the live credential store', async () => {
    fake.registerBot(TOKEN, WREN_INFO)
    const staleOther = {
      ...makeBot(),
      id: 'bot-other',
      telegramBots: [
        { telegramBotId: '800303', botUsername: 'wren_test_bot', ownerTelegramUserId: '9001' }
      ]
    }
    bots = [
      {
        ...bots[0],
        telegramBots: [
          {
            telegramBotId: '800303',
            botUsername: 'wren_test_bot',
            ownerTelegramUserId: '5001',
            ownerName: 'Maya Lin'
          }
        ]
      },
      staleOther
    ]
    const res = await connectTelegramWithToken({
      host,
      allBots: bots,
      updateBot,
      bot: bots[0],
      token: TOKEN,
      replaceTelegramBotId: '800303',
      apiBaseUrl: fake.baseUrl
    })
    expect(res).toMatchObject({
      ok: true,
      value: { status: 'pending', bot: { telegramBotId: '800303' } }
    })
    if (res.ok && res.value.status === 'pending') {
      expect(res.value.bot.ownerTelegramUserId).toBeUndefined()
    }
    // Drain any in-flight setMySettings call and a real server round-trip before asserting none was sent.
    await host.getClient('800303')?.getMe()
    await Promise.allSettled(pendingSettings)
    expect(pendingSettings).toHaveLength(0)
    expect(
      fake.recordedCalls.filter((c) => c.token === TOKEN && c.method === 'setMySettings')
    ).toEqual([])
  })
})

describe('Telegram pair codes', () => {
  it('keeps one code per bot and stops reading guesses after five wrong ones in an hour', () => {
    let now = NOW_MS
    let n = 100_000
    const codes = new TelegramClaimCodes(
      () => now,
      () => String(n++)
    )
    // The open dialog asks again every few seconds: same code each time.
    expect(codes.current('1')).toBe('pair 100000')
    expect(codes.current('1')).toBe('pair 100000')
    expect(codes.check('1', 'hello')).toBe('not_a_guess')
    expect(codes.check('1', 'pair 100000 please')).toBe('not_a_guess')
    for (let i = 0; i < 5; i++) {
      now += 1000
      expect(codes.check('1', 'pair 999999')).toBe('wrong')
      expect(codes.current('1')).toBe('pair 100000')
    }
    // Capped: even the right code is ignored until the hour passes.
    expect(codes.check('1', 'pair 100000')).toBe('locked')
    expect(codes.check('2', 'pair 999999')).toBe('wrong')

    now += TELEGRAM_CLAIM_CODE_TTL_MS
    expect(codes.current('1')).toBe('pair 100001')
    expect(codes.check('1', 'Pair  100001')).toBe('match')
    expect(codes.check('1', 'pair 100001')).toBe('wrong')
  })
})
