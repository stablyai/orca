import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type { TelegramMessage } from './telegram-api-types'
import type { TelegramBotCredential } from './telegram-credential-store'
import { TelegramRecentContext } from './telegram-recent-context'
import { TelegramRouter } from './telegram-router'
import { TelegramStateStore } from './telegram-state-store'

const makeBot = (members: Bot['members']): Bot =>
  BotSchema.parse({
    id: 'bot-scout',
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'ws-bot-scout',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members,
    slack: null,
    linear: null,
    github: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000
  })

const SCOUT_CRED: TelegramBotCredential = {
  telegramBotId: '100001001',
  botToken: ['100001001', `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':'),
  botUsername: 'scout_a8f29c10fe_bot',
  botName: 'Scout',
  botId: 'bot-scout',
  ownerUserId: '500001',
  ownerName: 'Maya Lin',
  ownerUsername: 'mayalin',
  updatedAt: '2026-12-09T00:00:00.000Z'
}

describe('messages handed over with a topic request', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function topicOf(members: Bot['members'] = []) {
    const dir = mkdtempSync(join(tmpdir(), 'telegram-topic-context-'))
    dirs.push(dir)
    const now = 1_700_000_100_000
    const router = new TelegramRouter({
      stateStore: new TelegramStateStore(join(dir, 'state.json')),
      recentContext: new TelegramRecentContext(),
      getBot: () => makeBot(members),
      now: () => now
    })
    const topic = {
      chat: { id: -100999, type: 'supergroup' as const, is_forum: true },
      message_thread_id: 200,
      is_topic_message: true,
      date: now / 1000
    }
    let id = 200
    const said = (name: 'Maya' | 'Nora', words: Partial<TelegramMessage>): TelegramMessage => ({
      message_id: ++id,
      ...topic,
      from: { id: name === 'Maya' ? 500001 : 700001, is_bot: false, first_name: name },
      ...words
    })
    const send = async (message: TelegramMessage) => {
      const routed = await router.routeUpdate(SCOUT_CRED, {
        update_id: message.message_id,
        message
      })
      return routed.kind === 'message' ? routed.context : routed.kind
    }
    return { said, send }
  }
  const nora = (text: string) => ({ kind: 'no_access', userId: '700001', name: 'Nora', text })
  const ask = '@scout_a8f29c10fe_bot look'

  it('says older messages are missing from the first request in a topic only when they are', async () => {
    const firstAsk = async (chats: number, reply = false) => {
      const { said, send } = topicOf()
      const posts = Array.from({ length: chats }, (_, at) =>
        said('Nora', { text: `chat ${at + 1}` })
      )
      for (const post of posts) {
        await send(post)
      }
      return send(said('Maya', { text: ask, ...(reply && { reply_to_message: posts[0] }) }))
    }
    const last19 = (from: number) =>
      Array.from({ length: 19 }, (_, at) => nora(`chat ${from + at}`))
    const quoted = { kind: 'quoted', name: 'Nora', noAccess: true, text: 'chat 1' }

    expect(await firstAsk(19)).toEqual(last19(1))
    expect(await firstAsk(20)).toEqual([{ kind: 'more' }, ...last19(2)])
    // The only one that did not fit is the one replied to.
    expect(await firstAsk(20, true)).toEqual([...last19(2), quoted])
    expect(await firstAsk(21, true)).toEqual([{ kind: 'more' }, ...last19(3), quoted])
  })

  it('hands over the message a topic request replies to once, as it reads now', async () => {
    const { said, send } = topicOf([
      { id: '-100999', name: 'Dev', kind: 'group', source: 'telegram', workspaceId: '100001001' }
    ])
    await send(said('Maya', { text: ask }))
    const plan = said('Maya', { text: '@lee meet on Monday, room 4' })
    const photo = [{ file_id: 'p', file_unique_id: 'p', width: 10, height: 10 }]
    const picture = said('Nora', { photo })
    await send(plan)
    const edited = { ...plan, text: '@lee meet on Tuesday, room 4' }
    expect(await send(said('Maya', { text: ask, reply_to_message: edited }))).toEqual([
      { kind: 'quoted', name: 'Maya', text: '@lee meet on Tuesday, room 4' }
    ])
    await send(picture)
    const both = await send(said('Maya', { text: ask, reply_to_message: picture }))
    // The quote has no command to save the picture; the earlier message does.
    expect(both).toMatchObject([
      { kind: 'earlier', text: expect.stringContaining('--download p') },
      { kind: 'quoted' }
    ])

    const next = said('Maya', { text: '@lee bring the draft and the notes' })
    await send(next)
    const part = { reply_to_message: next, quote: { text: 'the notes' } }
    expect(await send(said('Maya', { text: ask, ...part }))).toEqual([
      { kind: 'earlier', userId: '500001', name: 'Maya', text: next.text },
      { kind: 'quoted', name: 'Maya', text: 'the notes' }
    ])
  })

  it('does not say someone lacks access when their group may ask', async () => {
    const { said, send } = topicOf([
      { id: '-100999', name: 'Dev', kind: 'group', source: 'telegram', workspaceId: '100001001' }
    ])
    await send(said('Nora', { text: 'Safari 17' }))
    expect(await send(said('Maya', { text: ask }))).toEqual([
      { kind: 'earlier', userId: '700001', name: 'Nora', text: 'Safari 17' }
    ])
  })
})
