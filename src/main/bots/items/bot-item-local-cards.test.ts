import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { LarkApiError } from '../../lark/lark-http-transport'
import type { LarkDeliveryTarget } from '../../lark/lark-bridge-delivery'
import { putLarkItemCard } from '../../lark/lark-prompt-delivery'
import type { LarkRestClient } from '../../lark/lark-rest-client'
import { TelegramApiError } from '../../telegram/telegram-api-types'
import type { TelegramBotApiClient } from '../../telegram/telegram-bot-api'
import { buildPromptKeyboard, putTelegramItemCard } from '../../telegram/telegram-prompt-format'
import type { TelegramStateStore } from '../../telegram/telegram-state-store'
import { recordBotItemCardAnswer, type BotItemAnswerDeps } from './bot-item-answer-admission'
import {
  LocalItemCards,
  parseBotItemCardKey,
  type BotItemCardTap,
  type BotItemChatCard
} from './bot-item-local-cards'
import { BotItemSlackDrain } from './bot-item-slack-drain'
import { verifyDirectSlackOrigin, type BotItemSlackOrigin } from './bot-item-slack-origin'
import { callBotItemsOp, isBotItemsOp, type BotItemsRemote } from './bot-items-ops'
import { BotItemsStore } from './bot-items-store'

const ASSISTANT = { kind: 'bot', botId: 'scout', chatId: 'chat-1' } as const
const ACCOUNT = 'telegram:900'
const CHAT: BotItemSlackOrigin = {
  accountId: ACCOUNT,
  hostId: 'host-1',
  source: 'telegram',
  externalId: 'telegram:900:7001:dm',
  botId: 'scout',
  rootChatId: 'chat-1'
}
const LINK = {
  source: 'telegram',
  externalId: CHAT.externalId,
  sessionId: 'chat-1',
  paneKey: 'pane-1',
  bot: { kind: 'bot', botId: 'scout' }
} as const

const cleanups: (() => void)[] = []
afterEach(() =>
  cleanups
    .splice(0)
    .toReversed()
    .forEach((run) => run())
)

function setUp() {
  const dir = mkdtempSync(join(tmpdir(), 'item-local-cards-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const store = BotItemsStore.open(join(dir, 'items.sqlite'))
  cleanups.push(() => store.dispose())
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each call runs the real store's own method, as the worker does.
  const remote = new Proxy({} as BotItemsRemote, {
    get: (_, op) =>
      typeof op === 'string' && isBotItemsOp(op)
        ? async (...args: unknown[]) => callBotItemsOp(store, op, args)
        : undefined
  })
  /** The chat as its app shows it: one entry per message, edits in place. */
  const chat: (BotItemChatCard & { to: string })[] = []
  const state: {
    pending: boolean
    paused: boolean
    puts: number
    fails: Error | null
    connected: boolean
    link: Awaited<ReturnType<BotItemAnswerDeps['linkOfChat']>>
    notes: string[]
  } = {
    pending: false,
    paused: false,
    puts: 0,
    fails: null,
    connected: true,
    link: { ...LINK },
    notes: []
  }
  const bot = () => ({
    id: 'scout',
    paused: state.paused,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true }
  })
  const start = () => {
    const linkOfChat = async () => state.link
    const cards: LocalItemCards = new LocalItemCards({
      existingStore: async () => remote,
      queue: (local) =>
        new BotItemSlackDrain({
          existingStore: async () => remote,
          hostId: () => 'host-1',
          bot,
          linkOfChat,
          replyPending: () => state.pending,
          note: async (_bot, _chat, _id, text) => state.notes.push(text),
          accountId: () => null,
          knownAccountId: () => null,
          cloudFeatures: () => null,
          sync: () => Promise.reject(new Error('not the cloud')),
          retryDelaysMs: [],
          ...local
        }),
      put: async (intent, card, ref) => {
        state.puts += 1
        if (state.fails) {
          throw state.fails
        }
        if (!state.connected) {
          return null
        }
        const at = ref === undefined ? chat.length : Number(ref)
        chat[at] = { ...card, to: intent.externalId }
        return String(at)
      },
      record: recordBotItemCardAnswer,
      answerDeps: () => ({
        accountId: () => null,
        hostId: () => 'host-1',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a card's answer reads no other field.
        bot: bot as never,
        linkOfChat: async () => state.link,
        get: remote.get,
        itemSlackOrigin: remote.itemSlackOrigin,
        events: remote.events,
        ownerCommentByRequest: remote.ownerCommentByRequest,
        ownerComment: remote.ownerComment,
        changed: () => cards.each((drain) => drain.nudge()),
        sendOwedMail: () => {}
      })
    })
    cleanups.push(() => cards.each((drain) => drain.dispose()))
    cards.connected(ACCOUNT)
    return cards
  }
  const add = (title: string, slackOrigin?: BotItemSlackOrigin) =>
    store.add(
      {
        ownerBotId: 'scout',
        chatId: 'chat-1',
        source: { kind: 'thread', title: null },
        title,
        status: 'working',
        links: [],
        ...(slackOrigin ? { slackOrigin } : {})
      },
      ASSISTANT
    ).uid
  const ask = (uid: string, prompt: string, ...labels: string[]) =>
    store.set(
      uid,
      {
        status: 'needs_you',
        ask: { questions: [{ prompt, options: labels.map((label) => ({ label })) }] }
      },
      ASSISTANT
    )
  const answers = (uid: string) =>
    store
      .events(uid, 0, 100)
      .filter(({ kind, actor }) => kind === 'commented' && actor.kind === 'owner')
      .map(({ data, actor }) => [data.text, actor.kind === 'owner' ? actor.person?.name : null])
  /** One item with its question already in the chat. */
  const asked = async () => {
    const uid = add('Release notes', CHAT)
    ask(uid, 'Which day?', 'Tuesday', 'Thursday')
    const cards = start()
    await vi.waitFor(() => expect(chat).toHaveLength(1))
    await settle()
    return { uid, cards, drain: cards.drainOf(ACCOUNT), key: chat[0]!.key }
  }
  return { store, chat, state, start, add, ask, answers, asked }
}

const tap = (key: string, index: number, more: Partial<BotItemCardTap> = {}): BotItemCardTap => ({
  key,
  index,
  ref: '0',
  account: ACCOUNT,
  botId: 'scout',
  userId: '7001',
  role: 'owner',
  ...more
})
// Every step here resolves in-process, so a few turns of the event loop run all of them.
const settle = async () => {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

describe('item question cards in a Feishu / Lark or Telegram chat', () => {
  it('posts only into the chat a person started the item in', async () => {
    const { chat, state, start, add, ask } = setUp()
    ask(add('Tidy the wiki'), 'Delete the old pages?', 'Yes', 'No')
    const uid = add('Book a room', CHAT)
    ask(uid, 'Which room?', 'Garden', 'Roof')
    // The assistant's chat has since moved to another conversation.
    state.link = { ...LINK, externalId: 'telegram:900:-5000:topic:3' }
    const cards = start()
    await settle()
    expect(chat).toEqual([])
    state.link = { ...LINK }
    ask(uid, 'Which room now?', 'Garden', 'Roof')
    cards.drainOf(ACCOUNT).nudge()
    await vi.waitFor(() => expect(chat).toHaveLength(1))
    expect(chat[0]).toMatchObject({ to: CHAT.externalId, title: 'Book a room' })
  })

  it('counts an item as started in a chat only when a person asked for it there', () => {
    const message = (body: object): AgentJournalRenderItem => ({
      itemId: 'm1',
      revision: 1,
      sequence: 1,
      observedAt: 1,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a message body with the fields the check reads.
      body: { kind: 'message', role: 'user', blocks: [], ...body } as AgentJournalRenderItem['body']
    })
    const asker = {
      source: 'telegram',
      userId: '7001',
      role: 'member',
      place: { kind: 'direct_message', id: '@scout' }
    }
    const originOf = (body: object, turn: object = {}) =>
      verifyDirectSlackOrigin({
        accountId: ACCOUNT,
        hostId: 'host-1',
        botId: 'scout',
        rootChatId: 'chat-1',
        link: LINK,
        turn: {
          rootItemId: 'm1',
          actingOnRequestId: null,
          requestIds: [],
          originPlace: { source: 'telegram', placeId: '@scout' },
          ...turn
        },
        newestWindow: [message(body)]
      })
    const person = { origin: 'connector', asker }
    expect(originOf(person)).toEqual(CHAT)
    expect(originOf({})).toBeNull()
    expect(originOf(person, { typedByOwner: true })).toBeNull()
    expect(originOf(person, { automationRun: true })).toBeNull()
    expect(originOf(person, { requestIds: ['r1'] })).toBeNull()
    expect(originOf({ ...person, asker: { ...asker, app: true } })).toBeNull()
    expect(originOf({ ...person, asker: { ...asker, source: 'slack' } })).toBeNull()
  })

  it('shows one message per item across repeats, a replaced question and a restart', async () => {
    const { chat, state, start, ask, asked } = setUp()
    const { uid, drain } = await asked()
    drain.nudge()
    ask(uid, 'Which week?', 'First', 'Second')
    drain.nudge()
    await vi.waitFor(() => expect(chat[0]!.body).toBe('Which week?'))
    await settle()
    start()
    await settle()
    expect(chat).toHaveLength(1)
    // One post and one edit: nothing is sent again while the question stands.
    expect(state.puts).toBe(2)
  })

  it('closes a card after a restart by its own answer, with the words it showed', async () => {
    const { store, chat, start, add, ask, asked } = setUp()
    const { uid, cards } = await asked()
    ask(add('Book a room', CHAT), 'Which room?', 'Garden', 'Roof')
    cards.drainOf(ACCOUNT).nudge()
    await vi.waitFor(() => expect(chat).toHaveLength(2))
    store.ownerComment(uid, 'Tuesday', { kind: 'owner' })
    store.set(uid, { title: 'Release notes for the unannounced app' }, ASSISTANT)
    // Answered in Orca, then Orca restarted before the chat heard.
    start()
    await vi.waitFor(() =>
      expect(chat[0]).toMatchObject({
        title: 'Release notes',
        options: [],
        closed: { how: 'answeredInOrca', label: 'Tuesday' }
      })
    )
    expect(chat[1]!.closed).toBeUndefined()
  })

  it('does not repeat words the owner typed in Orca', async () => {
    const { store, chat, asked } = setUp()
    const { uid, drain } = await asked()
    store.ownerComment(uid, 'Neither, the budget is not approved', { kind: 'owner' })
    drain.nudge()
    await vi.waitFor(() => expect(chat[0]!.closed).toEqual({ how: 'answeredInOrca' }))
  })

  it('records one answer from concurrent taps, also after a restart, and none for an old question', async () => {
    const { chat, start, ask, answers, asked } = setUp()
    const { uid, key } = await asked()
    const cards = start()
    expect(await cards.answer(tap(key, 0, { account: 'telegram:901' }))).toBe(false)
    expect(await cards.answer(tap(key, 0, { botId: 'other' }))).toBe(false)
    expect(await cards.answer(tap(key, 0, { ref: '4' }))).toBe(false)
    expect(await cards.answer(tap(key, 7))).toBe(false)
    const member = { role: 'member', userId: '7002', name: 'Ben' } as const
    const got = await Promise.all([cards.answer(tap(key, 1, member)), cards.answer(tap(key, 0))])
    expect(got).toEqual([true, false])
    expect(answers(uid)).toEqual([['Thursday', 'Ben']])
    await vi.waitFor(() =>
      expect(chat[0]!.closed).toEqual({ how: 'answeredHere', label: 'Thursday' })
    )

    ask(uid, 'Which week?', 'First', 'Second')
    cards.drainOf(ACCOUNT).nudge()
    await vi.waitFor(() => expect(chat).toHaveLength(2))
    // The answered card stays as it was; the next question is its own message.
    expect(chat[0]!.closed).toEqual({ how: 'answeredHere', label: 'Thursday' })
    expect(await cards.answer(tap(key, 0))).toBe(false)
    expect(await cards.answer(tap(chat[1]!.key, 0))).toBe(false)
    expect(answers(uid)).toHaveLength(1)
  })

  it('refuses a tap while paused, once its chat is unlinked or the item has moved on', async () => {
    const { store, state, answers, asked } = setUp()
    const { uid, cards, key } = await asked()
    state.paused = true
    expect(await cards.answer(tap(key, 0))).toBe(false)
    state.paused = false
    state.link = null
    expect(await cards.answer(tap(key, 0))).toBe(false)
    state.link = { ...LINK }
    // The card still has its buttons: nothing has told the chat yet.
    store.reassign(uid, { kind: 'bot', botId: 'other', name: 'Other' }, ASSISTANT)
    expect(await cards.answer(tap(key, 0))).toBe(false)
    expect(answers(uid)).toEqual([])
  })

  it('closes an open card when its assistant is paused', async () => {
    const { chat, state, asked } = setUp()
    const { drain } = await asked()
    state.paused = true
    await drain.startRecovery()
    await vi.waitFor(() => expect(chat[0]!.closed).toEqual({ how: 'answerInOrca' }))
  })

  it('keeps a question asked in private out of the chat after a later comment', async () => {
    const { store, chat, start, add } = setUp()
    const uid = add('Release notes', CHAT)
    const questions = [{ prompt: 'Which salary band?', options: [{ label: 'A' }, { label: 'B' }] }]
    store.set(
      uid,
      { status: 'needs_you', ask: { questions }, suppressSlackOriginCard: true },
      ASSISTANT
    )
    store.set(uid, { status: 'needs_you', comment: 'Still waiting for you.' }, ASSISTANT)
    start()
    await settle()
    expect(chat).toEqual([])
  })

  it('takes tokens out of the card but still answers with the picked option', async () => {
    const { chat, start, add, ask, answers } = setUp()
    const token = `ghp_${'a1'.repeat(18)}`
    const uid = add(`Rotate ${token}`, CHAT)
    ask(uid, `Drop ${token}?`, `Drop ${token}`, `Keep ${token}`)
    const cards = start()
    await vi.waitFor(() => expect(chat).toHaveLength(1))
    await settle()
    expect(JSON.stringify(chat[0])).not.toContain(token)
    expect(await cards.answer(tap(chat[0]!.key, 1))).toBe(true)
    expect(answers(uid)).toEqual([[`Keep ${token}`, undefined]])
    await vi.waitFor(() => expect(chat[0]!.closed?.how).toBe('answeredHere'))
    expect(JSON.stringify(chat[0])).not.toContain(token)
  })

  it('offers no buttons when two options read alike without their tokens', async () => {
    const { chat, start, add, ask } = setUp()
    const [one, two] = ['a1', 'b2'].map((part) => `ghp_${part.repeat(18)}`)
    ask(add('Rotate keys', CHAT), 'Which key goes?', `Drop ${one}`, `Drop ${two}`)
    start()
    await settle()
    expect(chat.flatMap(({ options }) => options)).toEqual([])
  })

  it('posts what failed or waited for the app once it is reached again', async () => {
    const { chat, state, start, add, ask } = setUp()
    ask(add('Release notes', CHAT), 'Which day?', 'Tuesday', 'Thursday')
    state.connected = false
    const cards = start()
    await settle()
    const waited = state.puts
    expect(waited).toBeGreaterThan(0)
    state.connected = true
    state.fails = new Error('offline')
    cards.connected(ACCOUNT)
    await vi.waitFor(() => expect(state.puts).toBeGreaterThan(waited))
    await settle()
    expect(chat).toEqual([])
    state.fails = null
    cards.connected(ACCOUNT)
    await vi.waitFor(() => expect(chat).toHaveLength(1))
  })

  it('tells the owner in Orca when a card could not be posted', async () => {
    const { state, start, add, ask } = setUp()
    ask(add('Release notes', CHAT), 'Which day?', 'Tuesday', 'Thursday')
    state.fails = new Error('blocked by the user')
    start()
    await vi.waitFor(() => expect(state.notes).toHaveLength(1))
    expect(state.notes[0]).toContain("in the Telegram chat: Telegram couldn't post it")
  })

  it('shows an answer typed in the chat as answered, and a dropped question as not', async () => {
    const { store, chat, add, ask, asked } = setUp()
    const { uid, drain } = await asked()
    const dropped = add('Book a room', CHAT)
    ask(dropped, 'Which room?', 'Garden', 'Roof')
    drain.nudge()
    await vi.waitFor(() => expect(chat).toHaveLength(2))
    store.set(uid, { status: 'working' }, ASSISTANT)
    store.set(dropped, { status: 'canceled', reason: 'Not needed' }, ASSISTANT)
    drain.nudge()
    await vi.waitFor(() =>
      expect(chat.map(({ closed }) => closed?.how)).toEqual(['answered', 'noLongerWaiting'])
    )
  })

  it('posts an open card anew only when the app refuses the edit for good', async () => {
    const card = { key: 'k', title: 'Notes', body: 'Which week?', options: [] }
    const closed = { ...card, closed: { how: 'answeredInOrca' } } as const
    const lark = (code: number, httpStatus: number) =>
      new LarkApiError({ httpStatus, code, apiMessage: 'refused', path: '/' })
    const telegram = (description: string) =>
      new TelegramApiError({ method: 'editMessageText', httpStatus: 400, description })
    const put = async (error: Error, shown: BotItemChatCard) => {
      const refuse = async () => {
        throw error
      }
      const larkClient = {
        patchCardMessage: refuse,
        sendMessage: async () => ({ messageId: 'new' })
      }
      const telegramClient = {
        editMessageText: refuse,
        sendMessage: async () => ({ message_id: 9 })
      }
      /* oxlint-disable typescript/consistent-type-assertions -- SAFETY: only the calls above are made. */
      return error instanceof LarkApiError
        ? putLarkItemCard(
            larkClient as unknown as LarkRestClient,
            { chatId: 'oc_1' } as LarkDeliveryTarget,
            'x',
            shown,
            'old',
            new Set()
          )
        : putTelegramItemCard(
            telegramClient as unknown as TelegramBotApiClient,
            { addMessageToThread: async () => {} } as unknown as TelegramStateStore,
            { kind: 'dm', telegramBotId: '900', chatId: 7001 },
            'x',
            shown,
            '5'
          )
      /* oxlint-enable typescript/consistent-type-assertions */
    }
    expect(await put(lark(230031, 400), card)).toBe('new')
    expect(await put(lark(230031, 400), closed)).toBe('old')
    await expect(put(lark(1, 503), card)).rejects.toThrow('refused')
    await expect(put(lark(230027, 400), closed)).rejects.toThrow('refused')
    await expect(put(lark(99991663, 400), closed)).rejects.toThrow('refused')
    expect(await put(telegram('Bad Request: message to edit not found'), card)).toBe('9')
    expect(await put(telegram('Bad Request: message is not modified'), card)).toBe('5')
    await expect(put(telegram('Bad Request: chat not found'), closed)).rejects.toThrow('chat not')
    await expect(put(new Error('offline'), card)).rejects.toThrow('offline')
  })

  it('waits until the running reply has gone out', async () => {
    const { chat, state, start, add, ask } = setUp()
    ask(add('Release notes', CHAT), 'Which day?', 'Tuesday', 'Thursday')
    state.pending = true
    const drain = start().drainOf(ACCOUNT)
    await settle()
    drain.onConversationSettled(CHAT.externalId)
    await settle()
    expect(chat).toEqual([])
    state.pending = false
    drain.onConversationSettled(CHAT.externalId)
    await vi.waitFor(() => expect(chat).toHaveLength(1))
  })

  it('fits the item and question into a Telegram button', () => {
    const key = '647d0647-1dde-4982-b074-83a6c01fe2fc~4294967295'
    const options = Array.from({ length: 8 }, (_, id) => ({ id: String(id), label: `Day ${id}` }))
    const last = buildPromptKeyboard(key, options, false).inline_keyboard.flat().at(-1)!
    expect(last.callback_data).toBe(`p:${key}:7`)
    expect(parseBotItemCardKey(key)).toEqual({ uid: key.slice(0, 36), ask: 4_294_967_295 })
  })
})
