import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type { TelegramMessage } from './telegram-api-types'
import type { TelegramBotCredential } from './telegram-credential-store'
import { buildTelegramStartInput } from './telegram-media'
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
  const stores: TelegramStateStore[] = []

  afterEach(async () => {
    while (stores.length > 0) {
      await stores.pop()!.flush()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function createRouter(bots: Bot[], nowRef = { value: 1_700_000_100_000 }) {
    const dir = mkdtempSync(join(tmpdir(), 'telegram-router-'))
    dirs.push(dir)
    const stateStore = new TelegramStateStore(join(dir, 'state.json'))
    stores.push(stateStore)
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

  it('routes Stop but ignores prompt answers while the paired bot is paused', async () => {
    const bots = [makeBot('bot-scout', 'Scout')]
    const { router } = createRouter(bots)
    const from = { id: 500001, is_bot: false, first_name: 'Maya' }
    const answer = router.routeUpdate(SCOUT_CRED, {
      update_id: 1,
      callback_query: { id: 'answer', from, data: 'p:turn:0' }
    })
    bots[0] = { ...bots[0], paused: true }
    expect(await answer).toEqual({ kind: 'ignore' })
    expect(
      await router.routeUpdate(SCOUT_CRED, {
        update_id: 2,
        callback_query: { id: 'cancel', from, data: 's:turn' }
      })
    ).toMatchObject({ kind: 'callback', action: 'stop', token: 'turn', role: 'owner' })
  })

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

  it('keeps one entry for a group that became a supergroup, whichever chat tells first', async () => {
    const { router, stateStore, nowRef } = createRouter([makeBot('bot-scout', 'Scout')])
    const maya = { id: 500001, is_bot: false, first_name: 'Maya' }
    const [oldId, newId] = [-5555, -1005555]
    let id = 0
    const heard = (chatId: number, more = {}) =>
      router.routeUpdate(SCOUT_CRED, {
        update_id: ++id,
        message: {
          message_id: id,
          chat: { id: chatId, type: chatId === oldId ? 'group' : 'supergroup', title: 'Launch' },
          from: maya,
          date: Math.floor(nowRef.value / 1000),
          ...more
        }
      })
    const groups = () => stateStore.listGroupChats(SCOUT_CRED.telegramBotId)

    await heard(oldId, { text: 'hi' })
    await heard(newId, { text: 'hi' })
    expect(groups()).toEqual([newId, oldId])
    await heard(newId, { migrate_from_chat_id: oldId })
    expect(groups()).toEqual([newId])
    await heard(oldId, { text: 'late' })
    await heard(oldId, { migrate_to_chat_id: newId })
    expect(groups()).toEqual([newId])
  })

  it('strips the group mention but keeps the same username in inline code', async () => {
    const { router, nowRef } = createRouter([makeBot('bot-scout', 'Scout')])
    const routed = await router.routeUpdate(
      { ...SCOUT_CRED, botUsername: 'scout_bot' },
      {
        update_id: 1,
        message: {
          message_id: 1,
          chat: { id: -500, type: 'group' },
          from: { id: 500001, is_bot: false, first_name: 'Maya' },
          date: Math.floor(nowRef.value / 1000),
          text: '@scout_bot what does print("@scout_bot") print?',
          entities: [
            { type: 'mention', offset: 0, length: 10 },
            { type: 'code', offset: 21, length: 19 }
          ]
        }
      }
    )
    expect(routed).toMatchObject({ kind: 'message', text: 'what does print("@scout_bot") print?' })
  })

  it('uses each caption’s UTF-16 offsets for a pre block after an emoji and a hidden link', async () => {
    const { router, nowRef } = createRouter([makeBot('bot-scout', 'Scout')])
    const item = {
      chat: { id: -500, type: 'group' as const },
      from: { id: 500001, is_bot: false, first_name: 'Maya' },
      date: Math.floor(nowRef.value / 1000),
      media_group_id: 'album'
    }
    const first = {
      ...item,
      message_id: 1,
      document: { file_id: 'a', file_unique_id: 'a' },
      caption: '@scout_bot explain',
      caption_entities: [{ type: 'mention', offset: 0, length: 10 }]
    }
    const second = {
      ...item,
      message_id: 2,
      document: { file_id: 'b', file_unique_id: 'b' },
      caption: '📚 docs\n@scout_bot\n  next()\n@scout_bot',
      caption_entities: [
        { type: 'text_link', offset: 3, length: 4, url: 'https://example.com/?q=@scout_bot' },
        { type: 'pre', offset: 8, length: 19 },
        { type: 'mention', offset: 28, length: 10 }
      ]
    }
    const routed = await router.routeUpdate(
      { ...SCOUT_CRED, botUsername: 'scout_bot' },
      {
        update_id: 2,
        message: {
          ...first,
          caption: `${first.caption}\n${second.caption}`,
          album: [first, second]
        }
      }
    )
    expect(routed).toMatchObject({
      kind: 'message',
      text: 'explain\n📚 docs (https://example.com/?q=@scout_bot)\n@scout_bot\n  next()'
    })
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

  /** Scout in a group on its list, where it also takes Pip, a bot of someone else. */
  function withPip() {
    const scoutId = SCOUT_CRED.telegramBotId
    const inScout = { source: 'telegram' as const, workspaceId: scoutId }
    const bot = makeBot('bot-scout', 'Scout', [
      { id: '-1001', name: 'Launch', kind: 'group', ...inScout },
      { id: '700007', name: 'Pip', kind: 'app', ...inScout }
    ])
    const { router, stateStore, recentContext, nowRef } = createRouter([bot])
    const date = Math.floor(nowRef.value / 1000)
    const chat = { id: -1001, type: 'supergroup' as const, title: 'Launch' }
    const maya = { id: 500001, is_bot: false, first_name: 'Maya' }
    const pip = { id: 700007, is_bot: true, first_name: 'Pip' }
    const scout = { id: Number(scoutId), is_bot: true, first_name: 'Scout' }
    const name = `@${SCOUT_CRED.botUsername}`
    let id = 100
    const say = (from: TelegramMessage['from'], text: string, extra = {}) => {
      const at = text.indexOf('@')
      const named = { entities: [{ type: 'mention', offset: at, length: name.length }] }
      const message = { message_id: ++id, chat, from, date, text, ...(at === -1 ? {} : named) }
      return router.routeUpdate(SCOUT_CRED, { update_id: id, message: { ...message, ...extra } })
    }
    // Pip asks until it is refused: Scout's line.
    const untilStopped = async (text: string, extra = {}) => {
      for (let i = 0; i < 6; i += 1) {
        expect((await say(pip, `${name} and now?`, extra)).kind).toBe('message')
      }
      const line = await say(pip, `${name} ${text}`, extra)
      return line.kind === 'notice' ? line : expect.fail(line.kind)
    }
    const lastId = () => id
    return {
      bot,
      chat,
      date,
      lastId,
      maya,
      name,
      pip,
      recentContext,
      say,
      scout,
      scoutId,
      stateStore,
      untilStopped
    }
  }

  it('hears another bot only when it is listed and names this one, at most 6 times until a person speaks', async () => {
    const { bot, chat, date, maya, name, pip, recentContext, say, scout, scoutId, stateStore } =
      withPip()
    // An anonymous admin comes as one bot account that every group shares.
    await say({ id: 1087968824, is_bot: true, first_name: 'Group' }, `${name} hi`, {
      sender_chat: chat
    })
    expect(stateStore.listPeople(scoutId)).toEqual([])

    const first = await say(pip, `${name} check the build`)
    expect(first).toMatchObject({ kind: 'message', role: 'member', senderId: '700007' })
    expect(stateStore.listPeople(scoutId)).toMatchObject([{ userId: '700007', app: true }])
    if (first.kind === 'message') {
      const { asker } = buildTelegramStartInput(first, first.text, [])
      expect(asker).toMatchObject({ app: true })
      // The note that a person mentioned it.
      expect(asker?.note).toBeUndefined()
    }
    // What the assistant posts in that conversation, which the other bot replies to.
    await stateStore.addMessageToThread(scoutId, `telegram:${scoutId}:-1001:chain:102`, 90)
    const underAnswer = { reply_to_message: { message_id: 90, chat, from: scout, date } }
    expect((await say(pip, 'Working on it.', underAnswer)).kind).toBe('ignore')
    const again = []
    for (let i = 0; i < 8; i += 1) {
      // Half of them start a reply chain of their own.
      again.push((await say(pip, `${name} and now?`, i % 2 ? {} : underAnswer)).kind)
    }
    // The sixth in a row is its last; the next gets the one line, and the rest nothing.
    expect(again.join()).toBe(`${'message,'.repeat(5)}notice,ignore,ignore`)
    const goOn = await say(maya, 'go on', underAnswer)
    expect(goOn).toMatchObject({ kind: 'message', context: [] })
    expect((await say(pip, `${name} and now?`, underAnswer)).kind).toBe('message')

    expect((await say({ ...pip, id: 700008 }, `${name} hi`)).kind).toBe('ignore')
    // Off the list, what it wrote before is nobody's who may ask, though the group is allowed.
    bot.members = bot.members.filter((member) => member.kind === 'group')
    const kinds = recentContext
      .readContextItems(scoutId, chat.id, undefined, undefined, bot, '500001')
      .map((item) => ('userId' in item ? `${item.userId} ${item.kind}` : item.kind))
    expect([...new Set(kinds)].toSorted()).toEqual(['500001 earlier', '700007 no_access'])
    expect((await say(pip, `${name} hi`, { chat: { id: 700007, type: 'private' } })).kind).toBe(
      'ignore'
    )
  })

  it('says once that it stopped, also when the line may not have arrived', async () => {
    const { name, pip, say, untilStopped } = withPip()
    const line = await untilStopped('ship 2.4?')
    expect(line).toMatchObject({
      text: 'Another bot has asked me 6 times in a row, so I stopped here. Reply to me and we go on.',
      // Telegram would hand a reply to Pip.
      replyToMessageId: undefined
    })
    line.unsent?.()
    expect((await say(pip, `${name} and 2.5?`)).kind).toBe('ignore')
  })

  it('goes on once a person writes to anyone there, not for a channel’s post or someone joining', async () => {
    const { maya, name, pip, say, untilStopped } = withPip()
    await untilStopped('ship 2.4?')
    const channel = { id: -1009, type: 'channel' as const, title: 'News' }
    await say({ id: 777000, is_bot: false, first_name: 'Telegram' }, 'We shipped', {
      sender_chat: channel
    })
    expect((await say(pip, `${name} and 2.5?`)).kind).toBe('ignore')
    await say({ id: 900001, is_bot: false, first_name: 'Nora' }, '', { text: undefined })
    expect((await say(pip, `${name} and 2.5?`)).kind).toBe('ignore')
    const other = { entities: [{ type: 'mention', offset: 0, length: 8 }] }
    await say(maya, '@pip_bot', other)
    await say(maya, name)
    expect((await say(pip, `${name} and 2.5?`)).kind).toBe('ignore')
    expect((await say(maya, '@pip_bot carry on', other)).kind).toBe('ignore')
    await untilStopped('and 2.6?')
  })

  it('hands what it refused only to the reply to its line, once and cut short', async () => {
    const { chat, date, lastId, maya, name, pip, say, scout, scoutId, untilStopped } = withPip()
    await say(maya, `${name} work with Pip`)
    const conversation = `telegram:${scoutId}:-1001:chain:${lastId()}`
    const inChain = { reply_to_message: { message_id: lastId(), chat, from: scout, date } }
    const long = `ship 2.4? ${'x'.repeat(5_000)}`
    const line = await untilStopped(long, inChain)
    const refused = { message_id: lastId(), chat, from: pip, date, text: 'ship 2.4?' }
    await line.sent?.(9001)
    const told = async (text: string, extra = {}) => {
      const routed = await say(maya, text, extra)
      return routed.kind === 'message'
        ? routed.context.filter((item) => 'text' in item && item.text.includes('2.4'))
        : expect.fail(routed.kind)
    }
    expect(await told('hm', inChain)).toEqual([])
    expect(await told(`${name} hm`)).toEqual([])
    // Its own words, as any message replied to; not a second time beside them.
    expect(await told(`${name} hm`, { reply_to_message: refused })).toHaveLength(1)
    const text = 'Another bot has asked me 6 times'
    const underLine = { reply_to_message: { message_id: 9001, chat, from: scout, date, text } }
    const goesOn = await say(maya, 'go on', underLine)
    expect(goesOn).toMatchObject({ externalId: conversation })
    expect(goesOn.kind === 'message' && goesOn.context).toEqual([
      { kind: 'earlier', userId: '700007', name: 'Pip', text: `${name} ${long}`.slice(0, 2_000) }
    ])
    expect(await told('go on', underLine)).toEqual([])
  })
})
