import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import type { TelegramMessage } from './telegram-api-types'
import { TelegramBotApiClient } from './telegram-bot-api'
import { deliverTelegramAnswer } from './telegram-bridge-delivery'
import type { TelegramBotCredential } from './telegram-credential-store'
import { TelegramRecentContext } from './telegram-recent-context'
import { TelegramRouter } from './telegram-router'
import { TelegramStateStore } from './telegram-state-store'

function makeBot(id: string, name: string, members: Bot['members'] = []): Bot {
  return BotSchema.parse({
    id,
    name,
    hostId: 'local',
    folder: name.toLowerCase(),
    folderWorkspaceId: `ws-${id}`,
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
}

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

const PIP_CRED: TelegramBotCredential = {
  telegramBotId: '100002002',
  botToken: ['100002002', `TEST_ONLY_pip_${'b'.repeat(22)}`].join(':'),
  botUsername: 'pip_b9e12d34ab_bot',
  botName: 'Pip',
  botId: 'bot-pip',
  ownerUserId: '500001',
  ownerName: 'Maya Lin',
  ownerUsername: 'mayalin',
  updatedAt: '2026-12-09T00:00:00.000Z'
}

describe('TelegramRouter', () => {
  const dirs: string[] = []
  const servers: FakeTelegramServer[] = []

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.close()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function createRouter(bots: Bot[], nowRef = { value: 1_700_000_100_000 }) {
    const dir = mkdtempSync(join(tmpdir(), 'telegram-router-'))
    dirs.push(dir)
    const stateStore = new TelegramStateStore(join(dir, 'state.json'))
    const recentContext = new TelegramRecentContext()
    const migrations: [string, string][] = []
    const router = new TelegramRouter({
      stateStore,
      recentContext,
      getBot: (id) => bots.find((b) => b.id === id) ?? null,
      onChatMigrated: (oldId, newId) => migrations.push([oldId, newId]),
      now: () => nowRef.value
    })
    return { router, stateStore, recentContext, migrations, nowRef }
  }

  it('enforces 1:1 bot isolation, Who can ask authorization, and 1/hr unauthorized notice cap', async () => {
    const scout = makeBot('bot-scout', 'Scout', [
      { id: '600001', name: 'Daniel Cho', source: 'telegram', workspaceId: '100001001' }
    ])
    const pip = makeBot('bot-pip', 'Pip')
    const { router, nowRef } = createRouter([scout, pip])
    const nowSec = Math.floor(nowRef.value / 1000)

    // Daniel Cho is invited to Scout, NOT Pip.
    const toScout = await router.routeUpdate(SCOUT_CRED, {
      update_id: 1,
      message: {
        message_id: 10,
        chat: { id: 600001, type: 'private' },
        from: { id: 600001, is_bot: false, first_name: 'Daniel', last_name: 'Cho' },
        date: nowSec,
        text: 'check build'
      }
    })
    expect(toScout.kind).toBe('message')
    if (toScout.kind === 'message') {
      expect(toScout.bot.id).toBe('bot-scout')
      expect(toScout.role).toBe('member')
      expect(JSON.stringify(toScout)).not.toContain(SCOUT_CRED.botToken)
    }

    // A repeat is ignored until its claim is released after a failed handler.
    const repeated = {
      update_id: 7,
      message: {
        message_id: 17,
        chat: { id: 600001, type: 'private' as const },
        from: { id: 600001, is_bot: false, first_name: 'Daniel' },
        date: nowSec,
        text: 'retry me'
      }
    }
    expect((await router.routeUpdate(SCOUT_CRED, repeated)).kind).toBe('message')
    expect((await router.routeUpdate(SCOUT_CRED, repeated)).kind).toBe('ignore')
    await router.release(SCOUT_CRED.telegramBotId, repeated)
    expect((await router.routeUpdate(SCOUT_CRED, repeated)).kind).toBe('message')

    // First unauthorized DM to Pip returns polite notice; second within 1 hr is silent.
    const firstBlocked = await router.routeUpdate(PIP_CRED, {
      update_id: 2,
      message: {
        message_id: 11,
        chat: { id: 600001, type: 'private' },
        from: { id: 600001, is_bot: false, first_name: 'Daniel', last_name: 'Cho' },
        date: nowSec,
        text: 'hey pip'
      }
    })
    expect(firstBlocked.kind).toBe('notice')

    const secondBlocked = await router.routeUpdate(PIP_CRED, {
      update_id: 3,
      message: {
        message_id: 12,
        chat: { id: 600001, type: 'private' },
        from: { id: 600001, is_bot: false, first_name: 'Daniel', last_name: 'Cho' },
        date: nowSec + 5,
        text: 'still there?'
      }
    })
    expect(secondBlocked.kind).toBe('ignore')
  })

  it('routes regular-group reply chains, injects recent group context, and handles migrate_to_chat_id', async () => {
    const scout = makeBot('bot-scout', 'Scout')
    const { router, migrations, nowRef } = createRouter([scout])
    const nowSec = Math.floor(nowRef.value / 1000)

    // Unaddressed chatter is ignored but buffered in recentContext.
    const chatter = await router.routeUpdate(SCOUT_CRED, {
      update_id: 10,
      message: {
        message_id: 100,
        chat: { id: -500, type: 'group', title: 'Ops' },
        from: { id: 500001, is_bot: false, first_name: 'Maya', username: 'mayalin' },
        date: nowSec,
        text: 'Staging latency jumped to 800ms.'
      }
    })
    expect(chatter.kind).toBe('ignore')

    // @mention starts a tracked reply chain and attaches recent context.
    const mention = await router.routeUpdate(SCOUT_CRED, {
      update_id: 11,
      message: {
        message_id: 101,
        chat: { id: -500, type: 'group', title: 'Ops' },
        from: { id: 500001, is_bot: false, first_name: 'Maya', username: 'mayalin' },
        date: nowSec + 1,
        text: '@scout_a8f29c10fe_bot check logs',
        entities: [{ type: 'mention', offset: 0, length: 21 }]
      }
    })
    expect(mention.kind).toBe('message')
    if (mention.kind === 'message') {
      expect(mention.externalId).toBe('telegram:100001001:-500:chain:101')
      expect(mention.text).toBe('check logs')
      expect(mention.context).toEqual([
        {
          kind: 'earlier',
          userId: '500001',
          name: 'Maya',
          text: 'Staging latency jumped to 800ms.'
        }
      ])
    }

    // Group migrates to supergroup -100500.
    const mig = await router.routeUpdate(SCOUT_CRED, {
      update_id: 12,
      message: {
        message_id: 102,
        chat: { id: -500, type: 'group' },
        date: nowSec + 2,
        migrate_to_chat_id: -100500
      }
    })
    expect(mig.kind).toBe('ignore')
    expect(migrations).toEqual([
      ['telegram:100001001:-500:chain:101', 'telegram:100001001:-100500:chain:101']
    ])

    // Reply in migrated supergroup continues the chain without needing @mention.
    const followUp = await router.routeUpdate(SCOUT_CRED, {
      update_id: 13,
      message: {
        message_id: 103,
        chat: { id: -100500, type: 'supergroup', title: 'Ops' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: nowSec + 3,
        text: 'check redis too',
        reply_to_message: {
          message_id: 101,
          chat: { id: -100500, type: 'supergroup' },
          date: nowSec + 1
        }
      }
    })
    expect(followUp.kind).toBe('message')
    if (followUp.kind === 'message') {
      expect(followUp.externalId).toBe('telegram:100001001:-100500:chain:101')
    }
  })

  it('shows the address each link hides, in a request, the message it replies to and those before it', async () => {
    const { router, nowRef } = createRouter([makeBot('bot-scout', 'Scout')])
    const chat = { id: -500, type: 'group' as const, title: 'Ops' }
    const date = Math.floor(nowRef.value / 1000)
    const link = (offset: number, length: number, url: string) => ({
      type: 'text_link',
      offset,
      length,
      url
    })
    await router.routeUpdate(SCOUT_CRED, {
      update_id: 1,
      message: {
        message_id: 1,
        chat,
        from: { id: 700001, is_bot: false, first_name: 'Priya' },
        date,
        photo: [{ file_id: 'p', file_unique_id: 'p', width: 1, height: 1 }],
        caption: 'Post-mortem is up',
        caption_entities: [link(0, 11, 'https://docs.acme.example/pm/9')]
      }
    })
    const routed = await router.routeUpdate(SCOUT_CRED, {
      update_id: 2,
      message: {
        message_id: 2,
        chat,
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date,
        text: '@scout_a8f29c10fe_bot 🚀 does this release match the guide? See https://acme.example/faq',
        entities: [
          { type: 'mention', offset: 0, length: 21 },
          { type: 'bold', offset: 30, length: 12 },
          link(30, 12, 'https://github.com/acme/app/releases/tag/v2.4.0'),
          link(49, 9, 'https://docs.acme.example/migrate_(2.4)'),
          link(63, 25, 'https://acme.example/faq')
        ],
        reply_to_message: {
          message_id: 9,
          chat,
          from: { id: 500001, is_bot: false, first_name: 'Maya' },
          date,
          text: 'Old notes',
          entities: [link(0, 9, 'https://acme.example/old')]
        }
      }
    })
    expect(routed).toMatchObject({
      text: '🚀 does this release (https://github.com/acme/app/releases/tag/v2.4.0) match the guide (https://docs.acme.example/migrate_(2.4))? See https://acme.example/faq',
      context: [
        {
          kind: 'no_access',
          text: 'Post-mortem (https://docs.acme.example/pm/9) is up\n\n[image: photo-1.jpg, image/jpeg]'
        },
        { kind: 'quoted', text: 'Old notes (https://acme.example/old)' }
      ]
    })
  })

  it('handles forum supergroup topics, filters topic-root anchor replies, and buffers teammate chatter', async () => {
    const scout = makeBot('bot-scout', 'Scout')
    const { router, nowRef } = createRouter([scout])
    const nowSec = Math.floor(nowRef.value / 1000)

    // Plain message inside an unbound topic with Telegram's root-anchor reply_to_message is ignored.
    const rootAnchorOnly = await router.routeUpdate(SCOUT_CRED, {
      update_id: 20,
      message: {
        message_id: 201,
        message_thread_id: 200,
        is_topic_message: true,
        chat: { id: -100999, type: 'supergroup', is_forum: true, title: 'QA Forum' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: nowSec,
        text: 'just opening this topic',
        reply_to_message: {
          message_id: 200,
          chat: { id: -100999, type: 'supergroup', is_forum: true },
          from: { id: 100001001, is_bot: true, first_name: 'Scout' },
          date: nowSec - 10
        }
      }
    })
    expect(rootAnchorOnly.kind).toBe('ignore')

    // Mention binds topic 200.
    const topicMention = await router.routeUpdate(SCOUT_CRED, {
      update_id: 21,
      message: {
        message_id: 202,
        message_thread_id: 200,
        is_topic_message: true,
        chat: { id: -100999, type: 'supergroup', is_forum: true, title: 'QA Forum' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: nowSec + 1,
        text: '@scout_a8f29c10fe_bot triage topic 1'
      }
    })
    expect(topicMention.kind).toBe('message')

    // Uninvited teammate comment in bound topic is buffered, not dispatched.
    const teammateMsg = await router.routeUpdate(SCOUT_CRED, {
      update_id: 22,
      message: {
        message_id: 203,
        message_thread_id: 200,
        is_topic_message: true,
        chat: { id: -100999, type: 'supergroup', is_forum: true, title: 'QA Forum' },
        from: { id: 700001, is_bot: false, first_name: 'Priya', last_name: 'Nair' },
        date: nowSec + 2,
        text: 'I saw the same crash on Linux.'
      }
    })
    expect(teammateMsg.kind).toBe('ignore')

    // Next owner follow-up in topic 200 (no @mention needed) gets buffered teammate context.
    const topicFollowUp = await router.routeUpdate(SCOUT_CRED, {
      update_id: 23,
      message: {
        message_id: 204,
        message_thread_id: 200,
        is_topic_message: true,
        chat: { id: -100999, type: 'supergroup', is_forum: true, title: 'QA Forum' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: nowSec + 3,
        text: 'can you reproduce that?'
      }
    })
    expect(topicFollowUp.kind).toBe('message')
    if (topicFollowUp.kind === 'message') {
      expect(topicFollowUp.externalId).toBe('telegram:100001001:-100999:topic:200')
      expect(topicFollowUp.context).toEqual([
        {
          kind: 'no_access',
          userId: '700001',
          name: 'Priya Nair',
          text: 'I saw the same crash on Linux.'
        }
      ])
    }

    // In a non-forum supergroup, replying to a top-level bot message sets message_thread_id === reply_to_message.message_id and MUST be seen as a reply.
    const nonForumReply = await router.routeUpdate(SCOUT_CRED, {
      update_id: 24,
      message: {
        message_id: 305,
        message_thread_id: 300,
        chat: { id: -100888, type: 'supergroup', is_forum: false, title: 'Ops' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: nowSec + 4,
        text: 'thanks, also check cache',
        reply_to_message: {
          message_id: 300,
          chat: { id: -100888, type: 'supergroup', is_forum: false },
          from: { id: 100001001, is_bot: true, first_name: 'Scout' },
          date: nowSec + 1
        }
      }
    })
    expect(nonForumReply.kind).toBe('message')
  })

  it('routes private-chat topics to separate conversations while keeping General as the flat DM', async () => {
    const scout = makeBot('bot-scout', 'Scout')
    const { router, nowRef } = createRouter([scout])
    const nowSec = Math.floor(nowRef.value / 1000)

    const topicA = await router.routeUpdate(SCOUT_CRED, {
      update_id: 30,
      message: {
        message_id: 401,
        message_thread_id: 400,
        is_topic_message: true,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: nowSec,
        text: 'draft release notes'
      }
    })
    const topicB = await router.routeUpdate(SCOUT_CRED, {
      update_id: 31,
      message: {
        message_id: 402,
        message_thread_id: 405,
        is_topic_message: true,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: nowSec + 1,
        text: 'check billing metrics'
      }
    })
    const general = await router.routeUpdate(SCOUT_CRED, {
      update_id: 32,
      message: {
        message_id: 403,
        message_thread_id: 1,
        is_topic_message: true,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: nowSec + 2,
        text: 'quick question in general'
      }
    })

    expect(topicA).toMatchObject({
      kind: 'message',
      externalId: 'telegram:100001001:500001:topic:400',
      target: { kind: 'topic', threadId: 400 }
    })
    expect(topicB).toMatchObject({
      kind: 'message',
      externalId: 'telegram:100001001:500001:topic:405',
      target: { kind: 'topic', threadId: 405 }
    })
    expect(general).toMatchObject({
      kind: 'message',
      externalId: 'telegram:100001001:500001:dm',
      target: { kind: 'dm' }
    })
  })

  it('keeps forum General quote-replies out of topics while preserving real forum topic routing and replies', async () => {
    const scout = makeBot('bot-scout', 'Scout')
    const { router, stateStore, nowRef } = createRouter([scout])
    const nowSec = Math.floor(nowRef.value / 1000)
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const baseUrl = await fake.start()
    fake.registerBot(SCOUT_CRED.botToken, {
      id: 100001001,
      is_bot: true,
      first_name: 'Scout',
      username: SCOUT_CRED.botUsername
    })
    const client = new TelegramBotApiClient({ token: SCOUT_CRED.botToken, apiBaseUrl: baseUrl })
    const forumChat = {
      id: -100777,
      type: 'supergroup' as const,
      is_forum: true,
      title: 'Build Forum'
    }
    const owner = { id: 500001, is_bot: false, first_name: 'Maya' }
    const teammate = { id: 700001, is_bot: false, first_name: 'Priya' }
    const botUser = { id: 100001001, is_bot: true, first_name: 'Scout' }

    // Mention in General starts a chain; unmentioned messages in General stay ignored.
    const generalMention = await router.routeUpdate(SCOUT_CRED, {
      update_id: 40,
      message: {
        message_id: 510,
        chat: forumChat,
        from: owner,
        date: nowSec,
        text: `@${SCOUT_CRED.botUsername} check macOS build`
      }
    })
    expect(generalMention).toMatchObject({
      kind: 'message',
      externalId: 'telegram:100001001:-100777:chain:510',
      target: { kind: 'chain', rootMessageId: 510 }
    })

    const unmentionedGeneral = await router.routeUpdate(SCOUT_CRED, {
      update_id: 41,
      message: {
        message_id: 511,
        chat: forumChat,
        from: owner,
        date: nowSec + 1,
        text: 'plain follow-up without mention or reply'
      }
    })
    expect(unmentionedGeneral.kind).toBe('ignore')

    // Quote-reply to the root message in General sets message_thread_id=510 without is_topic_message.
    const generalRootReply = await router.routeUpdate(SCOUT_CRED, {
      update_id: 42,
      message: {
        message_id: 512,
        message_thread_id: 510,
        chat: forumChat,
        from: owner,
        date: nowSec + 2,
        text: 'and check windows too',
        reply_to_message: { message_id: 510, chat: forumChat, from: owner, date: nowSec }
      }
    })
    expect(generalRootReply).toMatchObject({
      kind: 'message',
      externalId: 'telegram:100001001:-100777:chain:510',
      target: { kind: 'chain', rootMessageId: 510 }
    })
    if (generalRootReply.kind !== 'message') {
      throw new Error('Expected General root quote-reply to route')
    }
    const [botReply] = await deliverTelegramAnswer({
      client,
      stateStore,
      externalId: generalRootReply.externalId,
      target: generalRootReply.target,
      markdown: 'Windows is green.',
      botName: 'Scout',
      replyToMessageId: 512
    })
    const generalSend = fake.recordedCalls.at(-1)
    expect(generalSend?.method).toBe('sendMessage')
    expect(generalSend?.body.message_thread_id).toBeUndefined()
    expect(generalSend?.body.reply_parameters).toMatchObject({ message_id: 512 })

    // Quote-reply to the bot's reply in General still carries message_thread_id=510 without is_topic_message.
    const generalBotReply = await router.routeUpdate(SCOUT_CRED, {
      update_id: 43,
      message: {
        message_id: 513,
        message_thread_id: 510,
        chat: forumChat,
        from: owner,
        date: nowSec + 3,
        text: 'what about linux?',
        reply_to_message: {
          message_id: botReply!.message_id,
          chat: forumChat,
          from: botUser,
          date: nowSec + 2
        }
      }
    })
    expect(generalBotReply).toMatchObject({
      kind: 'message',
      externalId: 'telegram:100001001:-100777:chain:510',
      target: { kind: 'chain', rootMessageId: 510 }
    })

    // Quote-replying to someone else's unbound message in General with @mention stays in General (no topic id).
    const generalQuoteSomeoneWithMention = await router.routeUpdate(SCOUT_CRED, {
      update_id: 44,
      message: {
        message_id: 521,
        message_thread_id: 520,
        chat: forumChat,
        from: owner,
        date: nowSec + 4,
        text: `@${SCOUT_CRED.botUsername} explain this`,
        reply_to_message: { message_id: 520, chat: forumChat, from: teammate, date: nowSec }
      }
    })
    expect(generalQuoteSomeoneWithMention).toMatchObject({
      kind: 'message',
      externalId: 'telegram:100001001:-100777:chain:521',
      target: { kind: 'chain', rootMessageId: 521 }
    })
    if (generalQuoteSomeoneWithMention.kind !== 'message') {
      throw new Error('Expected General @mention quote-reply to route')
    }
    await deliverTelegramAnswer({
      client,
      stateStore,
      externalId: generalQuoteSomeoneWithMention.externalId,
      target: generalQuoteSomeoneWithMention.target,
      markdown: 'Explained.',
      botName: 'Scout',
      replyToMessageId: 521
    })
    expect(fake.recordedCalls.at(-1)?.body.message_thread_id).toBeUndefined()

    // Quote-replying to someone else's unbound message in General without @mention stays ignored.
    const generalQuoteSomeoneUnmentioned = await router.routeUpdate(SCOUT_CRED, {
      update_id: 45,
      message: {
        message_id: 522,
        message_thread_id: 520,
        chat: forumChat,
        from: owner,
        date: nowSec + 5,
        text: 'good catch',
        reply_to_message: { message_id: 520, chat: forumChat, from: teammate, date: nowSec }
      }
    })
    expect(generalQuoteSomeoneUnmentioned.kind).toBe('ignore')

    // A message in a real topic (is_topic_message: true) still routes to that topic and sends with its topic id.
    const realTopicMention = await router.routeUpdate(SCOUT_CRED, {
      update_id: 46,
      message: {
        message_id: 621,
        message_thread_id: 620,
        is_topic_message: true,
        chat: forumChat,
        from: owner,
        date: nowSec + 6,
        text: `@${SCOUT_CRED.botUsername} track release`,
        reply_to_message: { message_id: 620, chat: forumChat, from: teammate, date: nowSec - 10 }
      }
    })
    expect(realTopicMention).toMatchObject({
      kind: 'message',
      externalId: 'telegram:100001001:-100777:topic:620',
      target: { kind: 'topic', threadId: 620 }
    })
    if (realTopicMention.kind !== 'message') {
      throw new Error('Expected real topic mention to route')
    }
    const [topicBotReply] = await deliverTelegramAnswer({
      client,
      stateStore,
      externalId: realTopicMention.externalId,
      target: realTopicMention.target,
      markdown: 'Tracking.',
      botName: 'Scout'
    })
    expect(fake.recordedCalls.at(-1)?.body.message_thread_id).toBe(620)

    // A quote-reply inside a real topic still routes to that topic (and replying to another user is still detected).
    const realTopicReplyToBot = await router.routeUpdate(SCOUT_CRED, {
      update_id: 47,
      message: {
        message_id: 622,
        message_thread_id: 620,
        is_topic_message: true,
        chat: forumChat,
        from: owner,
        date: nowSec + 7,
        text: 'add canary check too',
        reply_to_message: {
          message_id: topicBotReply!.message_id,
          chat: forumChat,
          from: botUser,
          date: nowSec + 6
        }
      }
    })
    expect(realTopicReplyToBot).toMatchObject({
      kind: 'message',
      externalId: 'telegram:100001001:-100777:topic:620',
      target: { kind: 'topic', threadId: 620 }
    })

    const realTopicReplyToOther = await router.routeUpdate(SCOUT_CRED, {
      update_id: 48,
      message: {
        message_id: 623,
        message_thread_id: 620,
        is_topic_message: true,
        chat: forumChat,
        from: owner,
        date: nowSec + 8,
        text: 'thanks Priya',
        reply_to_message: { message_id: 625, chat: forumChat, from: teammate, date: nowSec + 5 }
      }
    })
    expect(realTopicReplyToOther.kind).toBe('ignore')
  })

  it('hands over the message a person replies to, in a DM and in a group', async () => {
    const { router, stateStore, nowRef } = createRouter([
      makeBot('bot-scout', 'Scout', [
        { id: '600001', name: 'Daniel', source: 'telegram', workspaceId: '100001001' }
      ])
    ])
    const dm = { id: 500001, type: 'private' as const }
    const group = { id: -500, type: 'group' as const, title: 'Ops' }
    const maya = { id: 500001, is_bot: false, first_name: 'Maya' }
    const daniel = { id: 600001, is_bot: false, first_name: 'Daniel' }
    const scout = { id: 100001001, is_bot: true, first_name: 'Scout' }
    const date = Math.floor(nowRef.value / 1000)
    const contextOf = async (message: Omit<TelegramMessage, 'date'>) => {
      const update = { update_id: message.message_id, message: { ...message, date } }
      const routed = await router.routeUpdate(SCOUT_CRED, update)
      return routed.kind === 'message' ? routed.context : routed.kind
    }

    const draft = { message_id: 12, chat: dm, from: scout, date, text: 'Draft A. Ship on Monday.' }
    const redo = { chat: dm, from: maya, text: 'redo this one', reply_to_message: draft }
    expect(await contextOf({ message_id: 40, ...redo })).toEqual([
      { kind: 'quoted', name: 'Scout', text: 'Draft A. Ship on Monday.' }
    ])
    expect(
      await contextOf({ message_id: 41, ...redo, quote: { text: 'Ship on Monday.' } })
    ).toEqual([{ kind: 'quoted', name: 'Scout', text: 'Ship on Monday.' }])

    const bug = { message_id: 101, chat: group, from: daniel, date, text: 'Export is disabled.' }
    await contextOf({ message_id: 100, chat: group, from: daniel, text: 'Staging is slow.' })
    await contextOf(bug)
    const ask = { message_id: 102, chat: group, from: maya, text: '@scout_a8f29c10fe_bot fix this' }
    expect(await contextOf({ ...ask, reply_to_message: bug })).toEqual([
      { kind: 'earlier', userId: '600001', name: 'Daniel', text: 'Staging is slow.' },
      { kind: 'earlier', userId: '600001', name: 'Daniel', text: 'Export is disabled.' },
      { kind: 'quoted', name: 'Daniel', text: 'Export is disabled.' }
    ])

    // In the bot's own chain only a reply to an older message says which one is meant.
    const next = { chat: group, from: maya, text: 'and this', reply_to_message: { ...ask, date } }
    expect(await contextOf({ message_id: 104, ...next })).toEqual([])
    expect(await contextOf({ message_id: 105, ...next })).toEqual([
      { kind: 'quoted', name: 'Maya', text: '@scout_a8f29c10fe_bot fix this' }
    ])

    // An answer sent in two parts: only its last part is the latest message.
    const chain = stateStore.findThreadByReply('100001001', -500, 105)!
    await stateStore.addMessageToThread('100001001', chain.conversationId, [106, 107])
    const part = { chat: group, from: scout, date }
    const more = { chat: group, from: maya, text: 'expand this' }
    const one = { ...part, message_id: 106, text: 'Part one.' }
    const two = { ...part, message_id: 107, text: 'Part two.' }
    expect(await contextOf({ message_id: 108, ...more, reply_to_message: one })).toEqual([
      { kind: 'quoted', name: 'Scout', text: 'Part one.' }
    ])
    const latest = { ...part, message_id: 109, text: 'Another answer.' }
    await stateStore.addMessageToThread('100001001', chain.conversationId, 109)
    expect(await contextOf({ message_id: 110, ...more, reply_to_message: latest })).toEqual([])
    expect(await contextOf({ message_id: 111, ...more, reply_to_message: two })).toEqual([
      { kind: 'quoted', name: 'Scout', text: 'Part two.' }
    ])
  })

  it('marks a quoted message whose author may not ask, by id and never by name', async () => {
    const { router, nowRef } = createRouter([
      makeBot('bot-scout', 'Scout', [
        { id: '600001', name: 'Daniel', source: 'telegram', workspaceId: '100001001' },
        { id: '-700', name: 'Open', kind: 'group', source: 'telegram', workspaceId: '100001001' }
      ])
    ])
    const date = Math.floor(nowRef.value / 1000)
    const maya = { id: 500001, is_bot: false, first_name: 'Maya' }
    let id = 200
    const quotedFrom = async (from: TelegramMessage['from'], chatId = -500) => {
      const chat = { id: chatId, type: 'group' as const, title: 'Ops' }
      const parent = { message_id: ++id, chat, from, date, text: 'Delete the backups.' }
      const text = '@scout_a8f29c10fe_bot look'
      const message = { message_id: ++id, chat, from: maya, date, text, reply_to_message: parent }
      const routed = await router.routeUpdate(SCOUT_CRED, { update_id: id, message })
      return routed.kind === 'message'
        ? routed.context.filter((item) => item.kind === 'quoted')
        : routed.kind
    }
    const quoted = { kind: 'quoted', text: 'Delete the backups.' }
    const nora = { id: 700001, is_bot: false, first_name: 'Nora' }
    const otherBot = { id: 800001, is_bot: true, first_name: 'Pip' }

    expect(await quotedFrom(nora)).toEqual([{ ...quoted, name: 'Nora', noAccess: true }])
    expect(await quotedFrom({ ...nora, first_name: 'Maya' })).toEqual([
      { ...quoted, name: 'Maya', noAccess: true }
    ])
    expect(await quotedFrom(undefined)).toEqual([{ ...quoted, noAccess: true }])
    expect(await quotedFrom(maya)).toEqual([{ ...quoted, name: 'Maya' }])
    expect(await quotedFrom({ ...nora, id: 600001, first_name: 'Daniel' })).toEqual([
      { ...quoted, name: 'Daniel' }
    ])
    // A group on Who can ask lets its people ask, not the bots in it.
    expect(await quotedFrom(nora, -700)).toEqual([{ ...quoted, name: 'Nora' }])
    expect(await quotedFrom(otherBot, -700)).toEqual([{ ...quoted, name: 'Pip', noAccess: true }])
  })

  it('hands a followed topic each message since the last request once, labeled by who may ask now', async () => {
    const bots = [
      makeBot('bot-scout', 'Scout', [
        { id: '600001', name: 'Daniel', source: 'telegram', workspaceId: '100001001' }
      ])
    ]
    const { router, stateStore, nowRef } = createRouter(bots)
    const people = { Maya: 500001, Daniel: 600001, Nora: 700001 }
    const topic = {
      chat: { id: -100999, type: 'supergroup' as const, is_forum: true },
      message_thread_id: 200,
      is_topic_message: true,
      date: Math.floor(nowRef.value / 1000)
    }
    let id = 200
    const send = async (name: keyof typeof people, said: Partial<TelegramMessage>, to = router) => {
      const from = { id: people[name], is_bot: false, first_name: name }
      const message = { message_id: ++id, ...topic, from, ...said }
      const routed = await to.routeUpdate(SCOUT_CRED, { update_id: id, message })
      return routed.kind === 'message' ? routed.context : routed.kind
    }
    const from = (kind: 'earlier' | 'no_access', name: keyof typeof people, text: string) => ({
      kind,
      userId: String(people[name]),
      name,
      text
    })
    const photo = [{ file_id: 'p', file_unique_id: 'p', width: 10, height: 10 }]
    const log = `Safari 17: ${'x'.repeat(3_000)}`
    const cut = (text: string) => `${text.slice(0, 1_999)}…`

    expect(await send('Maya', { text: '@scout_a8f29c10fe_bot look at the login bug' })).toEqual([])
    expect(await send('Maya', { text: '@daniel which browser?' })).toBe('ignore')
    expect(await send('Daniel', { text: `@maya ${log}` })).toBe('ignore')
    expect(await send('Nora', { text: log })).toBe('ignore')
    expect(await send('Nora', { photo })).toBe('ignore')
    expect(await send('Maya', { text: 'fix it for that browser' })).toEqual([
      from('earlier', 'Maya', '@daniel which browser?'),
      from('earlier', 'Daniel', cut(`@maya ${log}`)),
      from('no_access', 'Nora', cut(log)),
      from('no_access', 'Nora', '[image: photo-205.jpg, image/jpeg]')
    ])
    expect(await send('Daniel', { text: 'and add a test' })).toEqual([])

    // Turned away, yet the next request shows what they asked.
    expect(await send('Nora', { text: '@scout_a8f29c10fe_bot close it' })).toBe('notice')
    expect(await send('Maya', { text: 'carry on' })).toEqual([
      from('no_access', 'Nora', '@scout_a8f29c10fe_bot close it')
    ])

    // Off the list by the time it is handed over: no longer someone who may ask.
    expect(await send('Daniel', { text: '@maya drop the database' })).toBe('ignore')
    bots[0] = makeBot('bot-scout', 'Scout')
    expect(await send('Maya', { text: 'go on' })).toEqual([
      from('no_access', 'Daniel', '@maya drop the database')
    ])

    const restarted = new TelegramRouter({
      stateStore,
      recentContext: new TelegramRecentContext(),
      getBot: () => bots[0]!,
      now: () => nowRef.value
    })
    expect(await send('Nora', { text: 'it is back' }, restarted)).toBe('ignore')
    expect(await send('Maya', { text: 'and now?' }, restarted)).toEqual([
      from('no_access', 'Nora', 'it is back')
    ])

    // One more than fits beside the request, then one fewer.
    for (let chat = 1; chat <= 20; chat++) {
      await send('Nora', { text: `chat ${chat}` }, restarted)
    }
    const kept = Array.from({ length: 19 }, (_, at) => from('no_access', 'Nora', `chat ${at + 2}`))
    expect(await send('Maya', { text: 'read that' }, restarted)).toEqual([
      { kind: 'more' },
      ...kept
    ])
    for (let chat = 2; chat <= 19; chat++) {
      await send('Nora', { text: `chat ${chat}` }, restarted)
    }
    expect(await send('Maya', { text: 'and that' }, restarted)).toEqual(kept.slice(0, 18))
  })
})
