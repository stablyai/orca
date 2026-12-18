import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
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

  afterEach(() => {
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
})
