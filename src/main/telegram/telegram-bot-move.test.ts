import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '#shared/bot-types'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { forgetMovedTelegramBots, keepTelegramBots, telegramBotsToMove } from './telegram-bot-move'
import { TelegramHostService } from './telegram-host-service'

const TOKEN = ['777001', `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const ID = '777001'
let dir: string
let fake: FakeTelegramServer
const hosts: TelegramHostService[] = []

async function computer(name: string) {
  let bot: Bot = BotSchema.parse({
    id: 'bot-scout',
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
  const host = new TelegramHostService({
    userDataPath: join(dir, name),
    getBots: () => [bot],
    seam: () => null,
    host: () => ({}),
    isEnabled: () => true,
    apiBaseUrl: fake.baseUrl
  })
  hosts.push(host)
  await host.start()
  const update = async (_: string, edit: (saved: Bot) => Partial<Bot>) => {
    bot = { ...bot, ...edit(bot) }
  }
  return { host, update, links: () => bot.telegramBots }
}
const write = (id: number) =>
  fake.pushUpdate(TOKEN, {
    update_id: id,
    message: {
      message_id: id,
      date: 1,
      chat: { id: 5, type: 'private' },
      from: { id: 5, is_bot: false, first_name: 'Ada' },
      text: 'Hi'
    }
  })

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'telegram-bot-move-'))
  fake = new FakeTelegramServer()
  await fake.start()
  fake.registerBot(TOKEN, {
    id: 777001,
    is_bot: true,
    first_name: 'Scout',
    username: 'scout_bot',
    can_join_groups: true,
    can_read_all_group_messages: true,
    supports_inline_queries: false
  })
})
afterEach(async () => {
  hosts.splice(0).forEach((host) => host.stop())
  await fake.close()
  await rm(dir, { recursive: true, force: true })
})

// Telegram hears only with the next question that a message was taken, and two that ask take them from each other.
it('goes on at the new computer where the old one stopped', async () => {
  const [old, next] = [await computer('old'), await computer('new')]
  await old.host.attachBot({
    telegramBotId: ID,
    botToken: TOKEN,
    botUsername: 'scout_bot',
    botId: 'bot-scout',
    ownerUserId: '5',
    updatedAt: 'now'
  })
  write(10)
  await vi.waitFor(() => expect(old.host.stateStore.getOffset(ID)).toBe(11))
  old.host.leaveBot('bot-scout')
  const sent = await telegramBotsToMove(old.host, 'bot-scout')
  await keepTelegramBots(next.host, next.update, sent)
  expect(next.host.stateStore.hasClaimed(ID, 'u:10')).toBe(true)
  write(11)
  await vi.waitFor(() => expect(next.host.stateStore.getOffset(ID)).toBe(12))
  expect(old.host.stateStore.getOffset(ID)).toBe(11)
  expect(next.links()).toMatchObject([{ telegramBotId: ID, ownerTelegramUserId: '5' }])

  // The answer got lost and it is asked again: what the new one did since stays.
  await keepTelegramBots(next.host, next.update, sent)
  expect(next.host.stateStore.getOffset(ID)).toBe(12)
  await forgetMovedTelegramBots(old.host, 'bot-scout')
  expect(await old.host.credentialStore.getBot(ID)).toBeNull()
  expect(await next.host.credentialStore.getBot(ID)).not.toBeNull()
})
