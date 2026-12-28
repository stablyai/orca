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
import type { BotItemChatOrigin } from './bot-item-chat-card-sql'
import {
  BotItemChatCards,
  parseBotItemCardKey,
  type BotItemCardTap,
  type BotItemChatCard,
  type BotItemChatCardsDeps
} from './bot-item-chat-cards'
import { verifyDirectChatOrigin } from './bot-item-slack-origin'
import { callBotItemsOp, isBotItemsOp, type BotItemsRemote } from './bot-items-ops'
import { BotItemsStore } from './bot-items-store'

const ASSISTANT = { kind: 'bot', botId: 'scout', chatId: 'chat-1' } as const
const CHAT: BotItemChatOrigin = {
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
  const dir = mkdtempSync(join(tmpdir(), 'item-chat-cards-'))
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
    puts: number
    editable: boolean
    link: Awaited<ReturnType<BotItemChatCardsDeps['linkOfChat']>>
  } = { pending: false, puts: 0, editable: true, link: { ...LINK } }
  const start = () => {
    const cards: BotItemChatCards = new BotItemChatCards({
      store: async () => remote,
      bot: () => ({
        paused: false,
        notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true }
      }),
      linkOfChat: async () => state.link,
      replyPending: async () => state.pending,
      accountOf: () => 'telegram:900',
      put: async (origin, card, ref) => {
        state.puts += 1
        if (ref !== undefined && !state.editable) {
          throw new Error('This message is too old to edit.')
        }
        const at = ref === undefined ? chat.length : Number(ref)
        chat[at] = { ...card, to: origin.externalId }
        return String(at)
      },
      changed: (items) => cards.sync(items.map(({ uid }) => uid)),
      sendOwedMail: () => {}
    })
    return cards
  }
  const add = (title: string, chatOrigin?: BotItemChatOrigin) =>
    store.add(
      {
        ownerBotId: 'scout',
        chatId: 'chat-1',
        source: { kind: 'thread', title: null },
        title,
        status: 'working',
        links: [],
        ...(chatOrigin ? { chatOrigin } : {})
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
  return { store, chat, state, start, add, ask, answers }
}

const tap = (key: string, index: number, more: Partial<BotItemCardTap> = {}): BotItemCardTap => ({
  key,
  index,
  account: 'telegram:900',
  botId: 'scout',
  userId: '7001',
  role: 'owner',
  ...more
})
// Every step here resolves in-process, so one turn of the event loop runs all of them.
const settle = () => new Promise((resolve) => setImmediate(resolve))

describe('item question cards in a Feishu / Lark or Telegram chat', () => {
  it('posts only into the chat a person started the item in', async () => {
    const { chat, state, start, add, ask } = setUp()
    const cards = start()
    const fromOrca = add('Tidy the wiki')
    ask(fromOrca, 'Delete the old pages?', 'Yes', 'No')
    cards.sync([fromOrca])
    // The assistant's chat has since moved to another conversation.
    const moved = add('Book a room', CHAT)
    ask(moved, 'Which room?', 'Garden', 'Roof')
    state.link = { ...LINK, externalId: 'telegram:900:-5000:topic:3' }
    cards.sync([moved])
    await settle()
    expect(chat).toEqual([])

    state.link = { ...LINK }
    cards.refresh()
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
      verifyDirectChatOrigin({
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
    const { chat, state, start, add, ask } = setUp()
    const uid = add('Release notes', CHAT)
    ask(uid, 'Which day?', 'Tuesday', 'Thursday')
    const cards = start()
    cards.sync([uid, uid])
    cards.refresh()
    await vi.waitFor(() => expect(chat).toHaveLength(1))
    ask(uid, 'Which week?', 'First', 'Second')
    cards.sync([uid])
    await vi.waitFor(() => expect(chat[0]!.body).toBe('Which week?'))
    start().refresh()
    await settle()
    expect(chat).toHaveLength(1)
    // One post and one edit: nothing is sent again while the question stands.
    expect(state.puts).toBe(2)
  })

  it('keeps two items open side by side and closes each by its own answer', async () => {
    const { store, chat, start, add, ask } = setUp()
    const cards = start()
    const [notes, room] = [add('Release notes', CHAT), add('Book a room', CHAT)]
    ask(notes, 'Which day?', 'Tuesday', 'Thursday')
    ask(room, 'Which room?', 'Garden', 'Roof')
    cards.sync([notes, room])
    await vi.waitFor(() => expect(chat).toHaveLength(2))
    expect(chat.map(({ closed }) => closed)).toEqual([undefined, undefined])
    store.ownerComment(notes, 'Tuesday', { kind: 'owner' })
    // Answered in Orca, then Orca restarted before the chat heard.
    start().refresh()
    await vi.waitFor(() =>
      expect(chat[0]).toMatchObject({ options: [], closed: { how: 'orca', label: 'Tuesday' } })
    )
    expect(chat[1]!.closed).toBeUndefined()
  })

  it('does not repeat words the owner typed in Orca', async () => {
    const { store, chat, start, add, ask } = setUp()
    const uid = add('Release notes', CHAT)
    ask(uid, 'Which day?', 'Tuesday', 'Thursday')
    const cards = start()
    cards.sync([uid])
    await vi.waitFor(() => expect(chat).toHaveLength(1))
    store.ownerComment(uid, 'Neither, the budget is not approved', { kind: 'owner' })
    cards.sync([uid])
    await vi.waitFor(() => expect(chat[0]!.closed).toEqual({ how: 'orca' }))
  })

  it('records one answer from concurrent taps, also after a restart, and none for an old question', async () => {
    const { chat, start, add, ask, answers } = setUp()
    const uid = add('Release notes', CHAT)
    ask(uid, 'Which day?', 'Tuesday', 'Thursday')
    start().sync([uid])
    await vi.waitFor(() => expect(chat).toHaveLength(1))
    const { key } = chat[0]!
    const cards = start()
    expect(await cards.answer(tap(key, 0, { account: 'telegram:901' }))).toBeNull()
    expect(await cards.answer(tap(key, 0, { botId: 'other' }))).toBeNull()
    expect(await cards.answer(tap(key, 7))).toBeNull()
    const member = { role: 'member', userId: '7002', name: 'Ben' } as const
    const got = await Promise.all([cards.answer(tap(key, 1, member)), cards.answer(tap(key, 0))])
    expect(got).toEqual(['Thursday', null])
    expect(answers(uid)).toEqual([['Thursday', 'Ben']])
    await vi.waitFor(() => expect(chat[0]!.closed).toEqual({ how: 'here', label: 'Thursday' }))

    ask(uid, 'Which week?', 'First', 'Second')
    expect(await cards.answer(tap(key, 0))).toBeNull()
    expect(answers(uid)).toHaveLength(1)
  })

  it('refuses a tap once its chat is unlinked or the item has moved on', async () => {
    const { store, chat, state, start, add, ask, answers } = setUp()
    const cards = start()
    const uid = add('Release notes', CHAT)
    ask(uid, 'Which day?', 'Tuesday', 'Thursday')
    cards.sync([uid])
    await vi.waitFor(() => expect(chat).toHaveLength(1))
    const { key } = chat[0]!
    state.link = null
    expect(await cards.answer(tap(key, 0))).toBeNull()
    state.link = { ...LINK }
    // The card still has its buttons: nothing has told the chat yet.
    store.reassign(uid, { kind: 'bot', botId: 'other', name: 'Other' }, ASSISTANT)
    expect(await cards.answer(tap(key, 0))).toBeNull()
    expect(answers(uid)).toEqual([])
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
    start().sync([uid])
    await settle()
    expect(chat).toEqual([])
  })

  it('takes tokens out of the card but still answers with the picked option', async () => {
    const { chat, start, add, ask, answers } = setUp()
    const cards = start()
    const token = `ghp_${'a1'.repeat(18)}`
    const uid = add(`Rotate ${token}`, CHAT)
    ask(uid, `Drop ${token}?`, `Drop ${token}`, `Keep ${token}`)
    cards.sync([uid])
    await vi.waitFor(() => expect(chat).toHaveLength(1))
    expect(JSON.stringify(chat[0])).not.toContain(token)
    await cards.answer(tap(chat[0]!.key, 1))
    expect(answers(uid)).toEqual([[`Keep ${token}`, undefined]])
    await vi.waitFor(() => expect(chat[0]!.closed?.how).toBe('here'))
    expect(JSON.stringify(chat[0])).not.toContain(token)
  })

  it('closes a card whose edit failed once the next reply in its chat goes out', async () => {
    const { store, chat, state, start, add, ask } = setUp()
    const cards = start()
    const uid = add('Release notes', CHAT)
    ask(uid, 'Which day?', 'Tuesday', 'Thursday')
    cards.sync([uid])
    await vi.waitFor(() => expect(chat).toHaveLength(1))
    store.ownerComment(uid, 'Tuesday', { kind: 'owner' })
    state.editable = false
    cards.sync([uid])
    await settle()
    state.editable = true
    cards.refresh('telegram:900:-5000:topic:3')
    await settle()
    expect(chat[0]!.closed).toBeUndefined()
    cards.refresh(CHAT.externalId)
    await vi.waitFor(() => expect(chat[0]!.closed).toEqual({ how: 'orca', label: 'Tuesday' }))
  })

  it('posts an open card anew only when the app refuses the edit for good', async () => {
    const card = { key: 'k', title: 'Notes', body: 'Which week?', options: [] }
    const closed = { ...card, closed: { how: 'orca' } } as const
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

  it('refuses an answer whose item moved between the check and the write', async () => {
    const { store, add, ask, answers } = setUp()
    const uid = add('Release notes', CHAT)
    ask(uid, 'Which day?', 'Tuesday', 'Thursday')
    const asked = store.get(uid)!.questionEvent!
    store.reassign(uid, { kind: 'bot', botId: 'other', name: 'Other' }, ASSISTANT)
    expect(() =>
      store.ownerComment(
        uid,
        'Tuesday',
        { kind: 'owner' },
        [],
        1,
        'r1',
        asked,
        false,
        [],
        [],
        undefined,
        CHAT
      )
    ).toThrow('moved on')
    expect(answers(uid)).toEqual([])
  })

  it('names the answer on the card after a long talk', async () => {
    const { store, chat, start, add, ask } = setUp()
    const uid = add('Release notes', CHAT)
    ask(uid, 'Which day?', 'Tuesday', 'Thursday')
    const cards = start()
    cards.sync([uid])
    await vi.waitFor(() => expect(chat).toHaveLength(1))
    for (let i = 0; i < 101; i += 1) {
      store.comment(uid, `Note ${i}`, ASSISTANT)
    }
    store.ownerComment(uid, 'Tuesday', { kind: 'owner' })
    cards.sync([uid])
    await vi.waitFor(() => expect(chat[0]!.closed).toEqual({ how: 'orca', label: 'Tuesday' }))
  })

  it('waits until the running reply has gone out', async () => {
    const { chat, state, start, add, ask } = setUp()
    const cards = start()
    const uid = add('Release notes', CHAT)
    ask(uid, 'Which day?', 'Tuesday', 'Thursday')
    state.pending = true
    cards.sync([uid])
    await settle()
    cards.refresh(CHAT.externalId)
    await settle()
    expect(chat).toEqual([])
    state.pending = false
    cards.refresh(CHAT.externalId)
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
