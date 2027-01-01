// Full offline fake-server E2E suite for the Telegram connector (zero real Telegram calls).
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import {
  FIXED_ISO,
  FIXED_NOW_MS,
  FIXED_NOW_SEC,
  fakeToken,
  makeBot,
  makeFakeCloud
} from './__tests__/telegram-e2e-fixtures'
import type { LocalActionContext } from '../local-connectors/chat-actions'
import { sendTelegramActionAttach } from './telegram-action-attach'
import { sendTelegramActionPost } from './telegram-action-refs'
import type { TelegramMessage } from './telegram-api-types'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramCredentialStore } from './telegram-credential-store'
import { TelegramHostService } from './telegram-host-service'
import { createTelegramPairingClient } from './telegram-pairing-client'
import { applyInitialTelegramText } from './telegram-initial-text'
import {
  clearActiveTelegramPairings,
  pollTelegramPairing,
  startTelegramPairing
} from './telegram-setup-service'
import { TelegramStateStore } from './telegram-state-store'

// Runs the real code; only lets a test await the background step.
vi.mock('./telegram-initial-text', { spy: true })

describe('Telegram connector offline E2E', () => {
  let dir = ''
  let fake: FakeTelegramServer
  let host: TelegramHostService
  let openHost: () => TelegramHostService
  let bots: Bot[]
  let seamListener: ((e: ConversationEvent) => void) | null = null
  let failStartsLeft = 0
  /** What the bot had sent before each message a chat took. */
  let told: string[][] = []
  let seamStarts: { externalId: string; prompt: string; asker: string }[] = []
  let seamSends: { externalId: string; text: string }[] = []
  let seamAnswers: { externalId: string; promptId: string; optionId: string }[] = []
  let owedReplies: {
    account: string
    deliveryId: string
    answerDeliveryId: string
    externalId: string
    prose: string
  }[] = []

  const SCOUT_TOKEN = fakeToken('800101', 'scout')
  const PIP_TOKEN = fakeToken('800202', 'pip')

  beforeEach(async () => {
    clearActiveTelegramPairings()
    dir = await mkdtemp(join(tmpdir(), 'orca-tg-e2e-'))
    fake = new FakeTelegramServer()
    seamListener = null
    seamStarts = []
    failStartsLeft = 0
    seamSends = []
    told = []
    seamAnswers = []
    owedReplies = []
    bots = [makeBot('bot-scout', 'Scout'), makeBot('bot-pip', 'Pip')]
    await fake.start()

    // Realistic seam stub: linkedChat returns null until started, and send throws external_conversation_not_found.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: offline E2E seam stub matching real seam contract
    const seamStub = {
      receipts: { known: () => false },
      watch: (_h: unknown, listener: (e: ConversationEvent) => void) => {
        seamListener = listener
        return () => {
          seamListener = null
        }
      },
      linkedChat: (key: { externalId: string }) =>
        seamStarts.some((s) => s.externalId === key.externalId)
          ? { sessionId: 's-1', worktreeId: 'ws-bot-scout' }
          : null,
      start: vi.fn(
        async (
          _h: unknown,
          key: { source: 'telegram'; externalId: string },
          _d: string,
          opts: { prompt: string; asker: { userId: string }; sentBefore?: { text: string }[] }
        ) => {
          if (failStartsLeft > 0) {
            failStartsLeft -= 1
            throw new Error('seam_busy')
          }
          told.push(opts.sentBefore?.map((p) => p.text) ?? [])
          seamStarts.push({
            externalId: key.externalId,
            prompt: opts.prompt,
            asker: opts.asker.userId
          })
          return { conversation: key, initial: { outcome: 'accepted' as const } }
        }
      ),
      send: vi.fn(
        async (
          _h: unknown,
          key: { externalId: string },
          _d: string,
          opts: { text: string; sentBefore?: { text: string }[] }
        ) => {
          if (!seamStarts.some((s) => s.externalId === key.externalId)) {
            throw new Error('external_conversation_not_found')
          }
          told.push(opts.sentBefore?.map((p) => p.text) ?? [])
          seamSends.push({ externalId: key.externalId, text: opts.text })
          return { outcome: 'accepted' as const }
        }
      ),
      answer: vi.fn(
        async (_h: unknown, key: { externalId: string }, promptId: string, optionId: string) => {
          seamAnswers.push({ externalId: key.externalId, promptId, optionId })
          return { outcome: 'accepted' as const }
        }
      ),
      cancel: vi.fn(async () => ({ outcome: 'accepted' as const }))
    } as unknown as ExternalConversationSeam

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: offline E2E reply journal stub
    const journalStub = {
      read: vi.fn(async () => []),
      fillOutcomes: vi.fn(async () => false),
      readOwed: vi.fn(async (account: string) =>
        owedReplies
          .filter((r) => r.account === account)
          .map((r) => ({
            account: r.account,
            deliveryId: r.deliveryId,
            conversation: { source: 'telegram' as const, externalId: r.externalId },
            sessionId: 's-1',
            epoch: 'e-1',
            messageId: 'm-1',
            queued: false,
            fill: {
              answerDeliveryId: r.answerDeliveryId,
              outcome: 'answered' as const,
              prose: r.prose,
              filledAt: FIXED_NOW_MS
            }
          }))
      ),
      sent: vi.fn(async (rows: { deliveryId: string }[]) => {
        const ids = new Set(rows.map((r) => r.deliveryId))
        owedReplies = owedReplies.filter((r) => !ids.has(r.deliveryId))
      })
    } as unknown as ConnectorReplyJournal

    openHost = () =>
      new TelegramHostService({
        userDataPath: dir,
        getBots: () => bots,
        seam: () => seamStub,
        host: () => ({}),
        replyJournal: () => journalStub,
        credentialStore: new TelegramCredentialStore(join(dir, 'bots.enc')),
        stateStore: new TelegramStateStore(join(dir, 'state.json')),
        isEnabled: () => true,
        apiBaseUrl: fake.baseUrl,
        now: () => FIXED_NOW_MS
      })
    host = openHost()
    await host.start()
  })

  afterEach(async () => {
    host.stop()
    await host.poller.stopAll()
    await host.stateStore.flush().catch(() => undefined)
    await fake.close()
    await rm(dir, { recursive: true, force: true })
  })

  const updateBot = async (id: string, updater: (saved: Bot) => Partial<Bot>) => {
    bots = bots.map((b) => (b.id === id ? { ...b, ...updater(b) } : b))
  }

  async function attachScoutAndPip() {
    fake.registerBot(SCOUT_TOKEN, {
      id: 800101,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c10fe_bot',
      can_join_groups: true,
      can_read_all_group_messages: true,
      supports_inline_queries: false
    })
    fake.registerBot(PIP_TOKEN, {
      id: 800202,
      is_bot: true,
      first_name: 'Pip',
      username: 'pip_b9e12d34ab_bot',
      can_join_groups: true,
      can_read_all_group_messages: true,
      supports_inline_queries: false
    })
    await host.attachBot({
      telegramBotId: '800101',
      botToken: SCOUT_TOKEN,
      botUsername: 'scout_a8f29c10fe_bot',
      botName: 'Scout',
      botId: 'bot-scout',
      ownerUserId: '5001',
      ownerName: 'Maya Lin',
      ownerUsername: 'mayalin',
      canReadAllGroupMessages: true,
      updatedAt: FIXED_ISO
    })
    await host.attachBot({
      telegramBotId: '800202',
      botToken: PIP_TOKEN,
      botUsername: 'pip_b9e12d34ab_bot',
      botName: 'Pip',
      botId: 'bot-pip',
      ownerUserId: '5001',
      ownerName: 'Maya Lin',
      ownerUsername: 'mayalin',
      canReadAllGroupMessages: true,
      updatedAt: FIXED_ISO
    })
  }

  it('completes one-tap pairing with 10-hex tag, enforces burn-on-read, and handles expiry', async () => {
    const cloud = makeFakeCloud(fake.baseUrl)
    const pairingClient = createTelegramPairingClient({ cloud: () => cloud })
    const started = await startTelegramPairing(
      pairingClient,
      { id: 'bot-scout', name: 'Scout' },
      undefined,
      FIXED_NOW_MS
    )
    expect(started.ok).toBe(true)
    if (!started.ok) {
      return
    }
    expect(started.value.pairingId).toMatch(/^[a-f0-9]{10}$/)
    fake.registerBot(SCOUT_TOKEN, {
      id: 800101,
      is_bot: true,
      first_name: 'Scout',
      username: started.value.suggestedUsername,
      can_join_groups: true,
      can_read_all_group_messages: true,
      supports_inline_queries: false
    })
    fake.completePairing(started.value.pairingId, {
      token: SCOUT_TOKEN,
      botUsername: started.value.suggestedUsername,
      ownerUserId: '5001',
      ownerName: 'Maya Lin',
      ownerUsername: 'mayalin'
    })
    const connected = await pollTelegramPairing({
      pairingClient,
      host,
      updateBot,
      pairingId: started.value.pairingId,
      apiBaseUrl: fake.baseUrl,
      now: FIXED_NOW_MS
    })
    expect(connected.status).toBe('connected')

    // Burn-on-read: second cloud poll returns expired.
    expect(await pairingClient.pollPairing(started.value.pairingId)).toEqual({
      ok: true,
      value: { status: 'expired' }
    })

    // Pairing expiry path.
    const exp = await startTelegramPairing(
      pairingClient,
      { id: 'bot-pip', name: 'Pip' },
      undefined,
      FIXED_NOW_MS
    )
    expect(exp.ok).toBe(true)
    if (exp.ok) {
      fake.expirePairing(exp.value.pairingId)
      const polled = await pollTelegramPairing({
        pairingClient,
        host,
        updateBot,
        pairingId: exp.value.pairingId,
        apiBaseUrl: fake.baseUrl,
        now: FIXED_NOW_MS
      })
      expect(polled.status).toBe('expired')
    }
  })

  it('fills only empty profile text, and only on a newly created bot', async () => {
    const cloud = makeFakeCloud(fake.baseUrl)
    const pairingClient = createTelegramPairingClient({ cloud: () => cloud })
    const pair = async (
      ownText: { description?: string; short_description?: string },
      replaceTelegramBotId?: string
    ) => {
      const started = await startTelegramPairing(
        pairingClient,
        bots.find((b) => b.id === 'bot-scout')!,
        replaceTelegramBotId,
        FIXED_NOW_MS
      )
      if (!started.ok) {
        throw new Error(started.error)
      }
      const { pairingId, suggestedUsername: username } = started.value
      fake.registerBot(SCOUT_TOKEN, {
        id: 800101,
        is_bot: true,
        first_name: 'Scout',
        username
      })
      Object.assign(fake.profileText(SCOUT_TOKEN), ownText)
      fake.completePairing(pairingId, {
        token: SCOUT_TOKEN,
        botUsername: username,
        ownerUserId: '5001'
      })
      const calls: string[] = []
      const res = await pollTelegramPairing({
        pairingClient,
        host,
        updateBot,
        pairingId,
        apiBaseUrl: fake.baseUrl,
        fetchFn: (input, init) => {
          calls.push(String(input))
          return fetch(input, init)
        },
        now: FIXED_NOW_MS
      })
      expect(res.status).toBe('connected')
      return calls
    }

    const textStep = () => vi.mocked(applyInitialTelegramText).mock.results.at(-1)?.value

    await pair({ description: 'Ask Maya’s Scout.' })
    await textStep()
    expect(fake.profileText(SCOUT_TOKEN)).toEqual({
      description: 'Ask Maya’s Scout.',
      short_description: 'An Orca bot'
    })

    // The same Telegram bot again: its owner may have cleared the text on purpose.
    const again = await pair({})
    expect(again.some((url) => url.endsWith('/getMe'))).toBe(true)
    expect(again.filter((url) => url.includes('Description'))).toEqual([])

    // Reconnect replaces an existing link, so it leaves the text alone too.
    await host.detachBot('800101')
    const replaced = await pair({}, '800101')
    expect(replaced.some((url) => url.endsWith('/getMe'))).toBe(true)
    expect(replaced.filter((url) => url.includes('Description'))).toEqual([])

    await host.detachBot('800101')
    await pair({ short_description: 'Maya’s helper' })
    await textStep()
    expect(fake.profileText(SCOUT_TOKEN)).toEqual({
      description: 'An Orca bot. It works on its owner’s computer and answers here.',
      short_description: 'Maya’s helper'
    })
  })

  it('retries an update whose handling failed instead of ignoring it as already seen', async () => {
    await attachScoutAndPip()
    failStartsLeft = 1
    fake.pushUpdate(SCOUT_TOKEN, {
      update_id: 1,
      message: {
        message_id: 10,
        date: FIXED_NOW_SEC,
        chat: { id: 5001, type: 'private' },
        from: { id: 5001, is_bot: false, first_name: 'Maya', username: 'mayalin' },
        text: 'Summarize status'
      }
    })
    await vi.waitFor(() => expect(seamStarts).toHaveLength(1), { timeout: 5000 })
    expect(failStartsLeft).toBe(0)
  })

  it('names a private topic only from its first message, so never over a name a person gave', async () => {
    await attachScoutAndPip()
    let messageId = 0
    const say = (topic: number, more: Partial<TelegramMessage>, from = 5001, chatId = from) =>
      fake.pushUpdate(SCOUT_TOKEN, {
        message: {
          message_id: (messageId += 1),
          date: FIXED_NOW_SEC,
          chat: { id: chatId, type: chatId < 0 ? 'supergroup' : 'private', is_forum: chatId < 0 },
          from: { id: from, is_bot: false, first_name: 'Maya' },
          is_topic_message: true,
          message_thread_id: topic,
          ...more
        }
      })
    const created = { forum_topic_created: { name: 'New chat', is_name_implicit: true as const } }
    /** A topic and its first message, which replies to the one that made it, as every later one. */
    const start = (topic: number, first: Partial<TelegramMessage>, from = 5001, chatId = from) => {
      const made = { ...created, date: first.date ?? FIXED_NOW_SEC }
      say(topic, made, from, chatId)
      const chat = { id: chatId, type: 'private' as const }
      const reply = { reply_to_message: { ...made, message_id: messageId, chat } }
      say(topic, { ...reply, ...first, date: FIXED_NOW_SEC }, from, chatId)
      return reply
    }
    const refusal = { status: 400, errorCode: 400, description: 'Bad Request: not enough rights' }
    fake.injectNextError(SCOUT_TOKEN, 'editForumTopic', refusal)
    const eleven = start(11, { text: '@scout_a8f29c10fe_bot plan the\ngarden  party' })
    start(12, { text: `Book ${'a'.repeat(72)}👩‍💻 now` })
    say(11, { ...eleven, text: 'and the cake' })
    // Telegram tells no bot of a rename, so a person may have named each of these by now.
    say(14, { ...start(14, { text: '🎉 1️⃣ ℹ️' }), text: 'find a train' })
    start(15, { text: 'water the plants', date: FIXED_NOW_SEC - 60 })
    // The first message came without its topic's number, so the next one isn't the first.
    const outside = { is_topic_message: undefined, message_thread_id: undefined }
    say(18, { ...start(18, { text: 'buy milk', ...outside }), text: 'paint the fence' })
    start(19, { text: 'mow the lawn', message_thread_id: undefined })
    start(20, { text: `${'🎉'.repeat(40)} words the cut drops` })
    start(16, { text: 'let me in' }, 6002)
    start(17, { text: '@scout_a8f29c10fe_bot hello' }, 5001, -1001234)
    await vi.waitFor(() =>
      expect(seamStarts.map((s) => s.externalId)).toContain('telegram:800101:-1001234:topic:17')
    )
    expect(seamSends.map((s) => s.text)).toContain('and the cake')
    const named = () => fake.recordedCalls.filter((c) => c.method === 'editForumTopic')
    await vi.waitFor(() =>
      expect(named().map(({ body: b }) => [b.message_thread_id, b.name])).toEqual([
        [11, 'plan the garden party'],
        [12, `Book ${'a'.repeat(72)}…`]
      ])
    )
  })

  it('enforces Who can ask, forum topic routing, and member inline approvals', async () => {
    bots[0] = makeBot('bot-scout', 'Scout', [
      { id: '5002', name: 'Sam Rivera', source: 'telegram', workspaceId: '800101' }
    ])
    await attachScoutAndPip()

    // Unauthorized user DM gets 1/hr notice and never reaches seam.
    fake.pushUpdate(SCOUT_TOKEN, {
      update_id: 1,
      message: {
        message_id: 20,
        date: FIXED_NOW_SEC,
        chat: { id: 6009, type: 'private' },
        from: { id: 6009, is_bot: false, first_name: 'Stranger' },
        text: 'Run deploy'
      }
    })
    await vi.waitFor(() => {
      expect(
        fake.recordedCalls.some(
          (c) => c.method === 'sendMessage' && Number(c.body.chat_id) === 6009
        )
      ).toBe(true)
    })
    expect(seamStarts).toHaveLength(0)

    // Forum topic mention with root-anchor reply routes cleanly.
    fake.pushUpdate(SCOUT_TOKEN, {
      update_id: 2,
      message: {
        message_id: 30,
        message_thread_id: 99,
        is_topic_message: true,
        date: FIXED_NOW_SEC,
        chat: { id: -1001234, type: 'supergroup', is_forum: true, title: 'Eng Forum' },
        from: {
          id: 5001,
          is_bot: false,
          first_name: 'Maya',
          last_name: 'Lin',
          username: 'mayalin'
        },
        reply_to_message: {
          message_id: 99,
          date: FIXED_NOW_SEC,
          chat: { id: -1001234, type: 'supergroup', is_forum: true }
        },
        text: '@scout_a8f29c10fe_bot check CI'
      }
    })
    await vi.waitFor(() => {
      expect(seamStarts.some((s) => s.externalId === 'telegram:800101:-1001234:topic:99')).toBe(
        true
      )
    })

    // Inline approval prompt: stranger click rejected with show_alert; invited member click resolves.
    seamListener?.({
      kind: 'prompt',
      worktreeId: 'ws-bot-scout',
      paneKey: 'pane-1',
      conversation: { source: 'telegram', externalId: 'telegram:800101:-1001234:topic:99' },
      prompt: {
        kind: 'approval',
        promptId: 'pr-1',
        tool: 'bash',
        summary: 'Run tests',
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
            Boolean(c.body.reply_markup) &&
            String(c.body.text).includes('Run tests')
        )
      ).toBe(true)
    })
    const promptCall = fake.recordedCalls.find(
      (c) =>
        c.method === 'sendMessage' &&
        Boolean(c.body.reply_markup) &&
        String(c.body.text).includes('Run tests')
    )!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake server recorded JSON body shape
    const markup = promptCall.body.reply_markup as {
      inline_keyboard: { callback_data: string }[][]
    }
    const approveData = markup.inline_keyboard[0]![0]!.callback_data

    fake.pushUpdate(SCOUT_TOKEN, {
      update_id: 3,
      callback_query: {
        id: 'cb-unauth',
        from: { id: 6009, is_bot: false, first_name: 'Stranger' },
        data: approveData
      }
    })
    await vi.waitFor(() => {
      expect(
        fake.recordedCalls.some(
          (c) =>
            c.method === 'answerCallbackQuery' &&
            c.body.callback_query_id === 'cb-unauth' &&
            c.body.text ===
              'Only the bot’s owner and people they added can answer. Ask the owner to add you.' &&
            c.body.show_alert === true
        )
      ).toBe(true)
    })
    expect(seamAnswers).toHaveLength(0)

    fake.pushUpdate(SCOUT_TOKEN, {
      update_id: 4,
      callback_query: {
        id: 'cb-member',
        from: { id: 5002, is_bot: false, first_name: 'Sam', last_name: 'Rivera' },
        data: approveData
      }
    })
    await vi.waitFor(() => {
      expect(seamAnswers).toHaveLength(1)
    })
    expect(seamAnswers[0]).toEqual({
      externalId: 'telegram:800101:-1001234:topic:99',
      promptId: 'pr-1',
      optionId: 'allow'
    })
    await vi.waitFor(() => {
      expect(
        fake.recordedCalls.some(
          (c) =>
            c.method === 'editMessageText' &&
            String(c.body.text ?? '').includes('✓ Approve by Sam Rivera')
        )
      ).toBe(true)
    })
  })

  it('gives what the bot sent first to the next message only, also after a restart', async () => {
    await attachScoutAndPip()
    const entry = {
      client: new TelegramBotApiClient({ token: SCOUT_TOKEN, apiBaseUrl: fake.baseUrl }),
      label: 'Maya',
      connected: () => true
    }
    const dest = { kind: 'chat', telegramBotId: '800101', chatId: 5001 } as const
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a post reads only these members.
    const context = { bot: bots[0], sessionId: 's-home', wakingTarget: null } as LocalActionContext
    const file = { filePath: join(dir, 'route.txt'), text: 'Our route.' }
    await writeFile(file.filePath, 'Harbour, island, harbour')
    const { stateStore } = host
    await sendTelegramActionPost(stateStore, entry, dest, { text: 'Does Friday work?' }, context)
    await sendTelegramActionAttach(stateStore, entry, dest, file, context)

    host.stop()
    await host.poller.stopAll()
    await host.stateStore.flush()
    host = openHost()
    await host.start()

    const chat = { id: 5001, type: 'private' as const }
    const from = { id: 5001, is_bot: false, first_name: 'Maya', username: 'mayalin' }
    const says = (id: number, text: string) =>
      fake.pushUpdate(SCOUT_TOKEN, {
        message: { message_id: 9000 + id, date: FIXED_NOW_SEC, chat, from, text }
      })
    says(1, 'Yes')
    await vi.waitFor(() => expect(told).toHaveLength(1), { timeout: 5000 })
    says(2, 'Thanks')
    await vi.waitFor(() => expect(told).toHaveLength(2), { timeout: 5000 })
    expect(told).toEqual([['Does Friday work?', 'Our route.\n\nSent route.txt'], []])
  })

  it('sends the working status without a sound, but not the answer or a post no request is proven for', async () => {
    await attachScoutAndPip()
    fake.pushUpdate(SCOUT_TOKEN, {
      update_id: 1,
      message: {
        message_id: 40,
        date: FIXED_NOW_SEC,
        chat: { id: 5001, type: 'private' },
        from: { id: 5001, is_bot: false, first_name: 'Maya', username: 'mayalin' },
        text: 'Is the build green?'
      }
    })
    await vi.waitFor(() =>
      expect(fake.recordedCalls.some((c) => c.method === 'sendMessage')).toBe(true)
    )
    const reply = (deliveryId: string, answerDeliveryId: string, prose: string) => ({
      account: 'telegram:800101',
      deliveryId,
      answerDeliveryId,
      externalId: 'telegram:800101:5001:dm',
      prose
    })
    owedReplies = [
      reply('report:1', 'report:1', 'Checking CI.'),
      reply('tg:800101:5001:40', 'tg:800101:5001:40', 'The build is green.')
    ]
    await host.bridge.drainReplies('800101')
    // The status is deleted, never edited into the answer: an edit might not notify anyone.
    expect(
      fake.recordedCalls
        .filter((c) => /^(sendMessage|editMessageText|deleteMessage)$/.test(c.method))
        .map((c) => [c.method, c.body.text, c.body.disable_notification])
    ).toEqual([
      ['sendMessage', 'Working on it…', true],
      ['sendMessage', 'Checking CI.', undefined],
      ['deleteMessage', undefined, undefined],
      ['sendMessage', 'The build is green.', undefined]
    ])
  })

  it('lets a group ask under its new id, and only while its entry and its move are known', async () => {
    const at = { source: 'telegram', kind: 'group', workspaceId: '800101' } as const
    const grant = { id: '-4100', name: 'Launch', ...at }
    const scout = (bots[0] = makeBot('bot-scout', 'Scout', [grant]))
    await attachScoutAndPip()
    const cred = host.getCredential('800101')!
    let id = 900
    const say = (chatId: number, more: object = {}, { router } = host) => {
      id += 1
      const chat = { id: chatId, type: 'supergroup' as const, title: 'Launch' }
      const from = { id: 6001, is_bot: false, first_name: 'Daniel' }
      const asks = {
        text: '@scout_a8f29c10fe_bot?',
        entities: [{ type: 'mention', offset: 0, length: 21 }]
      }
      const message = { message_id: id, date: FIXED_NOW_SEC, chat, from, ...asks, ...more }
      return router.routeUpdate(cred, { update_id: id, message })
    }
    await say(-2, { migrate_from_chat_id: -4100 })
    await say(-3, { migrate_from_chat_id: -2 })
    // Told again too late: it must not go back.
    await say(-2, { migrate_from_chat_id: -4100 })
    expect(await say(-3)).toMatchObject({ kind: 'message', role: 'member' })
    expect(await say(-4)).toMatchObject({ kind: 'notice' })
    expect(scout.members).toEqual([grant])

    await host.stateStore.flush()
    const restart = async (path: string) => {
      const stateStore = new TelegramStateStore(resolve(dir, path))
      await stateStore.load()
      const deps = { userDataPath: dir, getBots: () => bots, seam: () => null, host: () => ({}) }
      return new TelegramHostService({ ...deps, stateStore, now: () => FIXED_NOW_MS })
    }
    const restarted = await restart(host.stateStore.path)
    expect(await say(-3, {}, restarted)).toMatchObject({ kind: 'message' })
    expect(await say(-3, {}, await restart('lost.json'))).toMatchObject({ kind: 'notice' })
    // The owner takes it off the list, where it has its first id.
    scout.members = scout.members.filter((member) => member.id !== grant.id)
    expect(await say(-3, {}, restarted)).toMatchObject({ kind: 'notice' })
  })

  describe('Reconnect', () => {
    const OLD = '800101'
    const OTHER = '800505'
    const NEW = '800303'
    const NEW_TOKEN = fakeToken(NEW, 'scout_new')
    const link = (telegramBotId: string) => ({
      telegramBotId,
      botUsername: `scout_${telegramBotId}_bot`,
      ownerTelegramUserId: '5001'
    })
    const cred = (telegramBotId: string) => ({
      telegramBotId,
      botToken: fakeToken(telegramBotId, 'cred'),
      botUsername: `scout_${telegramBotId}_bot`,
      botId: 'bot-scout',
      ownerUserId: '5001',
      updatedAt: FIXED_ISO
    })
    let updateId = 100
    const canAsk = async (telegramBotId: string, userId: number) => {
      updateId += 1
      const routed = await host.router.routeUpdate(cred(telegramBotId), {
        update_id: updateId,
        message: {
          message_id: updateId,
          date: FIXED_NOW_SEC,
          chat: { id: userId, type: 'private' },
          from: { id: userId, is_bot: false, first_name: `Person ${userId}` },
          text: 'status?'
        }
      })
      return routed.kind === 'message'
    }
    const scout = () => bots.find((b) => b.id === 'bot-scout')!

    beforeEach(() => {
      bots = [
        {
          ...makeBot('bot-scout', 'Scout', [
            { id: '6001', name: 'Daniel Cho', source: 'telegram', workspaceId: OLD },
            { id: '6002', name: 'Priya Nair', source: 'telegram', workspaceId: OLD },
            { id: '6003', name: 'Lee Park', source: 'telegram' }
          ]),
          telegramBots: [link(OLD), link(OTHER)]
        }
      ]
    })

    async function startReconnect(save: typeof updateBot = updateBot) {
      const pairingClient = createTelegramPairingClient({
        cloud: () => makeFakeCloud(fake.baseUrl)
      })
      const started = await startTelegramPairing(pairingClient, scout(), OLD, FIXED_NOW_MS)
      if (!started.ok) {
        throw new Error(started.error)
      }
      const poll = () =>
        pollTelegramPairing({
          pairingClient,
          host,
          updateBot: save,
          pairingId: started.value.pairingId,
          apiBaseUrl: fake.baseUrl,
          now: FIXED_NOW_MS
        })
      return { pairingId: started.value.pairingId, poll }
    }

    it('moves only the replaced link’s people to the new bot, once it pairs', async () => {
      const { pairingId, poll } = await startReconnect()
      // Until the new bot pairs, the old link and its people stand, and only there.
      expect(await canAsk(OLD, 6001)).toBe(true)
      expect(await canAsk(OTHER, 6001)).toBe(false)

      // The owner removes Priya while Reconnect waits.
      await updateBot('bot-scout', (saved) => ({
        members: saved.members.filter((m) => m.id !== '6002')
      }))
      const username = fake.getPairing(pairingId)!.suggestedUsername
      fake.registerBot(NEW_TOKEN, {
        id: Number(NEW),
        is_bot: true,
        first_name: 'Scout',
        username,
        can_join_groups: true,
        can_read_all_group_messages: true,
        supports_inline_queries: false
      })
      fake.completePairing(pairingId, {
        token: NEW_TOKEN,
        botUsername: username,
        ownerUserId: '5001',
        ownerName: 'Maya Lin'
      })
      expect((await poll()).status).toBe('connected')

      expect(scout().telegramBots?.map((b) => b.telegramBotId)).toEqual([OTHER, NEW])
      expect(scout().members.map((m) => [m.id, m.workspaceId])).toEqual([
        ['6001', NEW],
        ['6003', undefined]
      ])
      expect(await canAsk(NEW, 6001)).toBe(true)
      expect(await canAsk(OTHER, 6001)).toBe(false)
      expect(await canAsk(NEW, 6002)).toBe(false)
      // A grant with no link id applies to no Telegram bot.
      expect(await canAsk(OTHER, 6003)).toBe(false)
      expect(host.getCredential(OLD)).toBeNull()
    })

    function handOver(pairingId: string, register: boolean) {
      const username = fake.getPairing(pairingId)!.suggestedUsername
      if (register) {
        fake.registerBot(NEW_TOKEN, {
          id: Number(NEW),
          is_bot: true,
          first_name: 'Scout',
          username,
          can_join_groups: true,
          can_read_all_group_messages: true,
          supports_inline_queries: false
        })
      }
      fake.completePairing(pairingId, {
        token: NEW_TOKEN,
        botUsername: username,
        ownerUserId: '5001',
        ownerName: 'Maya Lin'
      })
    }

    it('takes the new credential back when the record cannot be saved, so no link is half made', async () => {
      const before = structuredClone(scout())
      const failingSave = async () => {
        throw new Error('disk full')
      }
      const { pairingId, poll } = await startReconnect(failingSave)
      handOver(pairingId, true)
      await expect(poll()).rejects.toThrow('disk full')
      expect(scout()).toEqual(before)
      expect(host.getCredential(NEW)).toBeNull()
      expect(await host.credentialStore.listBots()).toEqual([])
      expect(await canAsk(OLD, 6001)).toBe(true)
    })

    it('leaves the record as it was when the new credential cannot be saved', async () => {
      const before = structuredClone(scout())
      vi.spyOn(host.credentialStore, 'saveBot').mockRejectedValueOnce(new Error('disk full'))
      const { pairingId, poll } = await startReconnect()
      handOver(pairingId, true)
      await expect(poll()).rejects.toThrow('disk full')
      expect(scout()).toEqual(before)
      expect(await canAsk(OLD, 6001)).toBe(true)
    })
  })
})
