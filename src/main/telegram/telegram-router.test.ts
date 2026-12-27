import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type { FakeTelegramServer } from './__tests__/fake-telegram-server'
import type { TelegramMessage } from './telegram-api-types'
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

const WORKER_CRED: TelegramBotCredential = {
  telegramBotId: '100003003',
  botToken: ['100003003', `TEST_ONLY_worker_${'c'.repeat(20)}`].join(':'),
  botUsername: 'worker_a8f29c10fe_bot',
  botName: 'Worker',
  botId: 'bot-worker',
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

  it('hears a bot sender in a group: it is recorded for Who can ask and admitted by mention', async () => {
    const worker = makeBot('bot-worker', 'Worker', [
      { id: '600001', name: 'Daniel Cho', source: 'telegram', workspaceId: '100003003' },
      { id: '800001', name: 'Pip', source: 'telegram', workspaceId: '100003003' }
    ])
    const { router, stateStore, nowRef } = createRouter([worker])
    const chat = { id: -600, type: 'group' as const, title: 'Ops' }
    const date = Math.floor(nowRef.value / 1000)
    const mention = {
      entities: [{ type: 'mention' as const, offset: 0, length: 20 }],
      text: '@worker_a8f29c10fe_bot deploy'
    }

    // A bot in the group names the bot: with Bot-to-Bot Communication Mode on, Telegram delivers it.
    const fromOtherBot = {
      message_id: 10,
      chat,
      from: { id: 800001, is_bot: true, first_name: 'Pip' },
      date,
      ...mention
    }
    const routed = await router.routeUpdate(WORKER_CRED, { update_id: 1, message: fromOtherBot })
    expect(routed.kind).toBe('message')
    if (routed.kind === 'message') {
      expect(routed.role).toBe('member')
    }

    // The bot sender is now known, so it can be put on Who can ask.
    expect(stateStore.listPeople('100003003').some((p) => p.userId === '800001')).toBe(true)

    // Without a mention the bot sender still lands in recent context, never as a run.
    const silent = { message_id: 11, chat, from: fromOtherBot.from, date: date + 1, text: 'built' }
    expect((await router.routeUpdate(WORKER_CRED, { update_id: 2, message: silent })).kind).toBe(
      'ignore'
    )
    expect(stateStore.listPeople('100003003').some((p) => p.userId === '800001')).toBe(true)
  })
})
