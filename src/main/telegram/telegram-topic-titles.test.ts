import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionStatusEvent } from '#shared/agent-session/agent-session-wire'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import type { TelegramMessage } from './telegram-api-types'
import { TelegramCredentialStore } from './telegram-credential-store'
import { TelegramHostService } from './telegram-host-service'
import { TelegramStateStore } from './telegram-state-store'

const NOW_MS = 1_700_000_000_000
const TOKEN = ['800101', `TEST_ONLY_topics_${'x'.repeat(22)}`].join(':')
const OWNER = 5001
const GROUP = -100_777

describe('Telegram private topic titles', () => {
  let dir = ''
  let nowMs = NOW_MS
  let nextId = 1
  let fake: FakeTelegramServer
  let host: TelegramHostService
  let started: string[]
  let chats: Map<
    string,
    { conversationName?: string; conversationNameSource?: 'user'; providerContextBoundary?: object }
  >
  /** Set to keep rename requests waiting; resolves once one is canceled. */
  let holdRenames: (() => void) | null
  let emitStatus: ((event: AgentSessionStatusEvent) => void) | null

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'orca-tg-topic-titles-'))
    fake = new FakeTelegramServer()
    nowMs = NOW_MS
    nextId = 1
    started = []
    chats = new Map()
    holdRenames = null
    emitStatus = null
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a chat's session id is its conversation id here
    const seam = {
      receipts: { known: () => false },
      watch: () => () => {},
      linkedChat: ({ externalId }: { externalId: string }) =>
        started.includes(externalId) ? { sessionId: externalId, worktreeId: 'w' } : null,
      start: async (_host: unknown, key: { externalId: string }) => {
        started.push(key.externalId)
        return { conversation: key, initial: { outcome: 'accepted' } }
      },
      send: async () => ({ outcome: 'accepted' })
    } as unknown as ExternalConversationSeam
    const chat = {
      deps: { store: { getConversation: (id: string) => chats.get(id) ?? null } },
      subscribeStatus: (subscriber: { emit: typeof emitStatus }) => {
        emitStatus = subscriber.emit
        return () => {
          emitStatus = null
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the name reads are reached
    const chatHost = {
      chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} }
    } as unknown as ExternalConversationHost
    await fake.start()
    fake.registerBot(TOKEN, {
      id: 800101,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_topics_bot'
    })
    host = new TelegramHostService({
      userDataPath: dir,
      getBots: () => [makeTestBot({ id: 'bot-scout', name: 'Scout' })],
      seam: () => seam,
      host: () => chatHost,
      credentialStore: new TelegramCredentialStore(join(dir, 'bots.enc')),
      stateStore: new TelegramStateStore(join(dir, 'state.json')),
      isEnabled: () => true,
      apiBaseUrl: fake.baseUrl,
      fetchFn: vi.fn<typeof fetch>((input, init) => {
        const canceled = holdRenames
        if (!canceled || !String(input).endsWith('/editForumTopic')) {
          return fetch(input, init)
        }
        return new Promise<Response>((_resolve, reject) =>
          init?.signal?.addEventListener('abort', () => {
            canceled()
            reject(new Error('aborted'))
          })
        )
      }),
      now: () => nowMs
    })
    await host.start()
    await attach()
  })

  afterEach(async () => {
    host.stop()
    await host.poller.stopAll()
    await host.stateStore.flush().catch(() => undefined)
    await fake.close()
    await rm(dir, { recursive: true, force: true })
  })

  const attach = () =>
    host.attachBot({
      telegramBotId: '800101',
      botToken: TOKEN,
      botUsername: 'scout_topics_bot',
      botId: 'bot-scout',
      ownerUserId: String(OWNER),
      canReadAllGroupMessages: true,
      updatedAt: '2026-12-09T00:00:00.000Z'
    })
  const push = (message: Partial<TelegramMessage>) =>
    fake.pushUpdate(TOKEN, {
      message: {
        message_id: nextId++,
        date: Math.floor(nowMs / 1000),
        chat: { id: OWNER, type: 'private' },
        from: { id: OWNER, is_bot: false, first_name: 'Maya' },
        ...message
      }
    })
  const inTopic = (threadId: number) => ({ is_topic_message: true, message_thread_id: threadId })
  const createTopic = (threadId: number, implicit: boolean) =>
    push({
      ...inTopic(threadId),
      forum_topic_created: {
        name: implicit ? 'New chat' : 'Taxes',
        ...(implicit ? { is_name_implicit: true as const } : {})
      }
    })
  const topicId = (threadId: number, chatId = OWNER) =>
    `telegram:800101:${chatId}:topic:${threadId}`
  const ask = async (threadId: number, text = 'hello') => {
    push({ ...inTopic(threadId), text })
    await vi.waitFor(() => expect(started).toContain(topicId(threadId)))
  }
  /** Orca saves the chat's name, then publishes it. */
  const nameChat = (sessionId: string, name: string, source?: 'user') => {
    chats.set(sessionId, {
      conversationName: name,
      ...(source ? { conversationNameSource: source } : {})
    })
    emitStatus?.({
      type: 'snapshot',
      sessions: [],
      conversationNames: [{ sessionId, conversationName: name }]
    })
  }
  const renames = () =>
    fake.recordedCalls
      .filter((call) => call.method === 'editForumTopic')
      .map(({ body }) => [body.chat_id, body.message_thread_id, body.name])
  /** A rename that must not happen would come before this topic's. */
  const settleWithProbe = async () => {
    createTopic(999, true)
    await ask(999)
    nameChat(topicId(999), 'Probe')
    await vi.waitFor(() => expect(renames()).toContainEqual([OWNER, 999, 'Probe']))
    return renames().filter(([, threadId]) => threadId !== 999)
  }

  it('follows the chat title in an automatically named topic, each title once', async () => {
    createTopic(77, true)
    await ask(77)
    nameChat(topicId(77), 'fix the login page')
    nameChat(topicId(77), 'Login page fix')
    nameChat(topicId(77), 'Login page fix')
    await ask(77, 'and the logout')
    expect(await settleWithProbe()).toEqual([
      [OWNER, 77, 'fix the login page'],
      [OWNER, 77, 'Login page fix']
    ])
  })

  it('takes a title the chat got before its topic was linked to it', async () => {
    createTopic(77, true)
    chats.set(topicId(77), { conversationName: 'Early title' })
    await ask(77)
    await vi.waitFor(() => expect(renames()).toEqual([[OWNER, 77, 'Early title']]))
  })

  it('keeps names the user chose, at creation or by renaming, and unknown ones', async () => {
    createTopic(70, false)
    await ask(70)
    nameChat(topicId(70), 'Title for a named topic')

    await ask(71)
    nameChat(topicId(71), 'Title for a topic Orca never saw created')

    createTopic(72, true)
    await ask(72)
    nameChat(topicId(72), 'First title')
    push({ ...inTopic(72), forum_topic_edited: { icon_custom_emoji_id: '1' } })
    await ask(72, 'icon changed')
    push({ ...inTopic(72), forum_topic_edited: { name: 'My own name' } })
    await ask(73)
    nameChat(topicId(72), 'Second title')

    expect(await settleWithProbe()).toEqual([[OWNER, 72, 'First title']])
  })

  it('cancels a waiting rename when the user names the topic', async () => {
    const canceled = vi.fn()
    holdRenames = canceled
    createTopic(77, true)
    await ask(77)
    nameChat(topicId(77), 'Orca title')
    push({ ...inTopic(77), forum_topic_edited: { name: 'My own name' } })
    await vi.waitFor(() => expect(canceled).toHaveBeenCalledOnce())
    holdRenames = null
    expect(await settleWithProbe()).toEqual([])
  })

  it('stops once a rename by the user could have expired unseen at Telegram', async () => {
    createTopic(77, true)
    await ask(77)
    nowMs += 86_400_000
    nameChat(topicId(77), 'A day later')
    expect(await settleWithProbe()).toEqual([])
  })

  it('leaves group topics, flat DMs and names typed in Orca alone', async () => {
    const group = { chat: { id: GROUP, type: 'supergroup' as const, is_forum: true } }
    push({
      ...group,
      ...inTopic(80),
      forum_topic_created: { name: 'General chat', is_name_implicit: true }
    })
    push({ ...group, ...inTopic(80), text: '@scout_topics_bot hello' })
    push({ text: 'flat hello' })
    const flat = `telegram:800101:${OWNER}:dm`
    await vi.waitFor(() => expect(started).toEqual([topicId(80, GROUP), flat]))
    nameChat(topicId(80, GROUP), 'Group title')
    nameChat(flat, 'Flat title')

    createTopic(81, true)
    await ask(81)
    nameChat(topicId(81), 'Private note', 'user')

    expect(await settleWithProbe()).toEqual([])
  })

  it('answers when the rename fails, and tries that title again with the next message', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    fake.injectNextError(TOKEN, 'editForumTopic', {
      status: 429,
      errorCode: 429,
      description: 'Too Many Requests'
    })
    createTopic(77, true)
    chats.set(topicId(77), { conversationName: 'Login page fix' })
    await ask(77)
    await vi.waitFor(() => expect(renames()).toHaveLength(1))
    expect(host.getPollerDiagnostics('800101').pollState).toBe('connected')
    expect(host.getPollerDiagnostics('800101').lastError).toBeUndefined()

    push({ ...inTopic(77), text: 'still there?' })
    await vi.waitFor(() =>
      expect(renames()).toEqual([
        [OWNER, 77, 'Login page fix'],
        [OWNER, 77, 'Login page fix']
      ])
    )
  })

  it('asks again for a refused title only with the next message, and never for one already shown', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const refuseNext = (description: string) =>
      fake.injectNextError(TOKEN, 'editForumTopic', { status: 400, errorCode: 400, description })
    createTopic(77, true)
    await ask(77)
    refuseNext('Bad Request: not enough rights to manage topics')
    nameChat(topicId(77), 'Login page fix')
    expect(await settleWithProbe()).toEqual([[OWNER, 77, 'Login page fix']])
    nameChat('another-chat', 'Other')
    nameChat(topicId(999), 'Probe 2')
    await vi.waitFor(() => expect(renames()).toContainEqual([OWNER, 999, 'Probe 2']))
    expect(renames().filter(([, threadId]) => threadId === 77)).toHaveLength(1)

    refuseNext('Bad Request: TOPIC_NOT_MODIFIED')
    push({ ...inTopic(77), text: 'try again' })
    await vi.waitFor(() =>
      expect(renames().filter(([, threadId]) => threadId === 77)).toHaveLength(2)
    )
    push({ ...inTopic(77), text: 'and again' })
    push({ ...inTopic(998), text: 'after it' })
    await vi.waitFor(() => expect(started).toContain(topicId(998)))
    nameChat(topicId(999), 'Probe 3')
    await vi.waitFor(() => expect(renames()).toContainEqual([OWNER, 999, 'Probe 3']))
    expect(renames().filter(([, threadId]) => threadId === 77)).toHaveLength(2)
  })

  it('does not follow a topic whose creation was still being read when the bot disconnected', async () => {
    let finishReading = () => {}
    const recordPerson = host.stateStore.recordPerson.bind(host.stateStore)
    const reading = vi
      .spyOn(host.stateStore, 'recordPerson')
      .mockImplementationOnce(async (...args) => {
        await new Promise<void>((resolve) => (finishReading = resolve))
        return recordPerson(...args)
      })
    createTopic(77, true)
    await vi.waitFor(() => expect(reading).toHaveBeenCalledOnce())
    const detached = host.detachBot('800101')
    finishReading()
    await detached

    const canceled = vi.fn()
    holdRenames = canceled
    push({ ...inTopic(77), forum_topic_edited: { name: 'My own name' } })
    started.push(topicId(77))
    await attach()
    nameChat(topicId(77), 'Orca title')
    await ask(998)
    expect(canceled).not.toHaveBeenCalled()
    holdRenames = null
    expect(await settleWithProbe()).toEqual([])
  })

  it('keeps a name the user gave while Orca was away, when the queued updates arrive', async () => {
    await host.detachBot('800101')
    createTopic(77, true)
    chats.set(topicId(77), { conversationName: 'Orca title' })
    push({ ...inTopic(77), text: 'hello' })
    push({ ...inTopic(77), forum_topic_edited: { name: 'My own name' } })
    await attach()
    await vi.waitFor(() => expect(started).toContain(topicId(77)))
    expect(await settleWithProbe()).toEqual([])
  })

  it('does not send a title set after the chat was cleared', async () => {
    createTopic(77, true)
    await ask(77)
    chats.set(topicId(77), { conversationName: 'Typed in Orca', providerContextBoundary: {} })
    emitStatus?.({ type: 'snapshot', sessions: [], conversationNames: [] })
    expect(await settleWithProbe()).toEqual([])
  })

  it('masks a key in the title, even one the length limit would cut', async () => {
    createTopic(77, true)
    const key = `ghp_${'a1B2'.repeat(9)}`
    chats.set(topicId(77), { conversationName: `${'x '.repeat(55)}${key}` })
    await ask(77)
    await vi.waitFor(() => expect(renames()).toHaveLength(1))
    expect(String(renames()[0][2])).not.toContain('a1B2')
  })

  it("fits Telegram's 128 characters without splitting an emoji", async () => {
    createTopic(77, true)
    chats.set(topicId(77), { conversationName: `${'a'.repeat(126)}😀 and more` })
    await ask(77)
    await vi.waitFor(() => expect(renames()).toEqual([[OWNER, 77, `${'a'.repeat(126)}…`]]))
  })
})
