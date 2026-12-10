import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BOT_MAX_MEMBERS, BotSchema, type Bot } from '../../shared/bot-types'

import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramCredentialStore } from './telegram-credential-store'
import {
  isTelegramUserAllowed,
  mergeTelegramAllowlistMembers,
  sendTelegramDirectMessage,
  TelegramMidTurnReplies
} from './telegram-direct-send'
import { TelegramHostService } from './telegram-host-service'
import { disconnectTelegramBot, finishTelegramConnect } from './telegram-setup-service'
import { TelegramStateStore } from './telegram-state-store'

const TOKEN = ['777010', `TEST_ONLY_direct_${'a'.repeat(20)}`].join(':')

describe('Telegram direct sending and connection ownership', () => {
  let dir = ''
  let fake: FakeTelegramServer
  let host: TelegramHostService
  let credentialStore: TelegramCredentialStore
  let bot: Bot

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'orca-tg-direct-'))
    fake = new FakeTelegramServer()
    fake.registerBot(TOKEN, {
      id: 777010,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_direct_bot'
    })
    await fake.start()
    bot = BotSchema.parse({
      id: 'bot-1',
      name: 'Scout',
      hostId: 'local',
      folder: 'scout',
      folderWorkspaceId: 'ws-1',
      agent: 'claude',
      avatar: null,
      paused: false,
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      members: [],
      slack: null,
      linear: null,
      github: null,
      createdAt: 1,
      updatedAt: 1
    })
    credentialStore = new TelegramCredentialStore(join(dir, 'bots.enc'))
    host = new TelegramHostService({
      userDataPath: dir,
      getBots: () => [bot],
      seam: () => null,
      host: () => ({}),
      credentialStore,
      stateStore: new TelegramStateStore(join(dir, 'state.json')),
      isEnabled: () => true,
      apiBaseUrl: fake.baseUrl
    })
    await host.start()
  })

  afterEach(async () => {
    host.stop()
    await fake.close()
    await rm(dir, { recursive: true, force: true })
  })

  it('enforces fail-closed allowlist rules per Telegram bot', () => {
    const cred = { telegramBotId: '777010', ownerUserId: '5001' }
    const members = [
      { id: '6002', name: 'Alex', source: 'telegram', workspaceId: '777010' },
      { id: '7003', name: 'OtherBot', source: 'telegram', workspaceId: '888888' },
      { id: '8004', name: 'SlackOnly', source: 'slack', workspaceId: '777010' },
      { id: '9005', name: 'Untagged', source: 'telegram' }
    ]
    expect(isTelegramUserAllowed({ telegramBotId: '777010' }, { members: [] }, '5001')).toBe(false)
    expect(isTelegramUserAllowed(cred, { members }, '5001')).toBe(true)
    expect(isTelegramUserAllowed(cred, { members }, '6002')).toBe(true)
    expect(isTelegramUserAllowed(cred, { members }, '7003')).toBe(false)
    expect(isTelegramUserAllowed(cred, { members }, '8004')).toBe(false)
    expect(isTelegramUserAllowed(cred, { members }, '9005')).toBe(false)
    expect(isTelegramUserAllowed(cred, { members }, '9999')).toBe(false)

    const merged = mergeTelegramAllowlistMembers(members, '777010', '5001', [
      { userId: '5001' },
      { userId: '6002' },
      { userId: '6009', name: 'Sam' }
    ])
    expect(merged?.map((m) => m.id)).toEqual(['6002', '7003', '8004', '9005', '6009'])
  })

  it('delivers and deduplicates mid-turn replies directly to Telegram without ConnectorCloud', async () => {
    await host.attachBot({
      telegramBotId: '777010',
      botToken: TOKEN,
      botUsername: 'scout_direct_bot',
      botName: 'Scout',
      botId: bot.id,
      ownerUserId: '5001',
      updatedAt: '2026-01-01T00:00:00.000Z'
    })
    const replies = new TelegramMidTurnReplies()
    const externalId = 'telegram:777010:5001:dm'

    const [first, duplicate] = await Promise.all([
      replies.deliver(host, externalId, 'reply-1', 'Progress update **1**'),
      replies.deliver(host, externalId, 'reply-1', 'Progress update **1**')
    ])
    expect(first?.status).toBe('posted')
    expect(duplicate).toEqual(first)
    expect(await replies.deliver(host, externalId, 'reply-1', 'Progress update **1**')).toEqual(
      first
    )
    const sent = fake.recordedCalls.filter((c) => c.token === TOKEN && c.method === 'sendMessage')
    expect(sent).toHaveLength(1)
    expect(String(sent[0]?.body.text ?? '')).toContain('<b>1</b>')
  })

  it('keeps the first bot connected when another tries to connect or disconnect its token', async () => {
    const updateBot = async () => {}
    const connect = (botId: string) =>
      finishTelegramConnect({
        host,
        updateBot,
        apiBaseUrl: fake.baseUrl,
        input: { botId, token: TOKEN, ownerUserId: '5001' }
      })
    const [first, second] = await Promise.all([connect(bot.id), connect('bot-2')])
    expect(first.status).toBe('connected')
    expect(second).toEqual({ status: 'auth_error', error: 'telegram_bot_already_linked' })
    await disconnectTelegramBot(host, updateBot, 'bot-2', '777010')
    expect(host.getCredential('777010')?.botId).toBe(bot.id)
    expect((await connect(bot.id)).status).toBe('connected')
  })

  it('refuses overflow before storing Telegram credentials', async () => {
    bot.members = Array.from({ length: BOT_MAX_MEMBERS }, (_, i) => ({
      id: `m${i}`,
      name: `Member ${i}`
    }))
    await expect(
      finishTelegramConnect({
        host,
        updateBot: async (_id, edit) => {
          bot = { ...bot, ...edit(bot) }
        },
        apiBaseUrl: fake.baseUrl,
        input: {
          botId: bot.id,
          token: TOKEN,
          ownerUserId: '5001',
          allowedUsers: [{ userId: '6002' }]
        }
      })
    ).rejects.toThrow('bot_members_full:')
    expect(bot.members).toHaveLength(BOT_MAX_MEMBERS)
    expect(await credentialStore.getBot('777010')).toBeNull()
  })

  it('retries credential deletion even after the active credential is cleared', async () => {
    const updateBot = async (_id: string, edit: (saved: Bot) => Partial<Bot>) => {
      bot = { ...bot, ...edit(bot) }
    }
    await finishTelegramConnect({
      host,
      updateBot,
      apiBaseUrl: fake.baseUrl,
      input: { botId: bot.id, token: TOKEN, ownerUserId: '5001' }
    })
    vi.spyOn(credentialStore, 'deleteBot').mockRejectedValueOnce(new Error('disk write failed'))
    const disconnect = () => disconnectTelegramBot(host, updateBot, bot.id, '777010')
    await expect(disconnect()).rejects.toThrow('disk write failed')
    expect(bot.telegramBots).toHaveLength(1)
    expect(host.getCredential('777010')).toBeNull()
    await disconnect()
    expect(bot.telegramBots).toEqual([])
    expect(await credentialStore.getBot('777010')).toBeNull()
  })

  it('does not report a post when the formatter produces no messages', async () => {
    await finishTelegramConnect({
      host,
      updateBot: async () => {},
      apiBaseUrl: fake.baseUrl,
      input: { botId: bot.id, token: TOKEN, ownerUserId: '5001' }
    })
    const text = '| A | B |\n| --- | --- |'
    expect(
      await sendTelegramDirectMessage({ host, bot, telegramBotId: '777010', userId: '5001', text })
    ).toEqual({ ok: false, error: 'telegram_reply_empty' })
    await expect(
      new TelegramMidTurnReplies().deliver(host, 'telegram:777010:5001:dm', 'empty', text)
    ).rejects.toThrow('telegram_reply_empty')
  })

  it('does not resend an accepted chunk after a later chunk fails', async () => {
    await finishTelegramConnect({
      host,
      updateBot: async () => {},
      apiBaseUrl: fake.baseUrl,
      input: { botId: bot.id, token: TOKEN, ownerUserId: '5001' }
    })
    const addToThread = host.stateStore.addMessageToThread.bind(host.stateStore)
    vi.spyOn(host.stateStore, 'addMessageToThread').mockImplementationOnce((...args) => {
      fake.injectNextError(TOKEN, 'sendMessage', {
        status: 403,
        errorCode: 403,
        description: 'Forbidden'
      })
      return addToThread(...args)
    })
    const replies = new TelegramMidTurnReplies()
    const deliver = () =>
      replies.deliver(host, 'telegram:777010:5001:dm', 'partial', 'word '.repeat(1000))
    await expect(deliver()).rejects.toThrow()
    await expect(deliver()).rejects.toThrow('telegram_reply_partial')
    expect(fake.recordedCalls.filter((call) => call.method === 'sendMessage')).toHaveLength(2)
  })
})
