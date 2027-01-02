import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '#shared/bot-types'
import { applyBotUpdates } from '#shared/rpc-contract/bots-params'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { forgetMovedTelegramBots, keepTelegramBots, telegramBotsToMove } from './telegram-bot-move'
import { defaultTelegramCredentialStorePath } from './telegram-credential-store'
import { TelegramHostService } from './telegram-host-service'
import { commitTelegramLink } from './telegram-link-record'
import { emptyTelegramBotState } from './telegram-state-codec'

const TOKEN = ['777001', `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const ID = '777001'
const CREDENTIAL = {
  telegramBotId: ID,
  botToken: TOKEN,
  botUsername: 'scout_bot',
  botId: 'bot-scout',
  ownerUserId: '5',
  updatedAt: 'now'
}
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
    bot = applyBotUpdates(bot, edit(bot))
  }
  return { host, update, bot: () => bot }
}
const lifecycleOf = (host: TelegramHostService | null) => ({
  startIfConfigured: async () => host,
  credentialFilePath: () => defaultTelegramCredentialStorePath(join(dir, 'old'))
})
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
it.each([false, true])(
  'goes on at the new computer where the old one stopped (brief: %s)',
  async (isBrief) => {
    const [old, next] = [await computer('old'), await computer('new')]
    await old.host.attachBot(CREDENTIAL)
    write(10)
    await vi.waitFor(() => expect(old.host.stateStore.getOffset(ID)).toBe(11))
    old.host.leaveBot('bot-scout')
    const sent = await telegramBotsToMove(old.host, 'bot-scout', isBrief)
    await keepTelegramBots(next.host, next.update, next.bot(), sent)
    expect(next.host.stateStore.hasClaimed(ID, 'u:10')).toBe(true)
    write(11)
    await vi.waitFor(() => expect(next.host.stateStore.getOffset(ID)).toBe(12))
    expect(old.host.stateStore.getOffset(ID)).toBe(11)
    expect(next.bot().telegramBots).toMatchObject([{ telegramBotId: ID, ownerTelegramUserId: '5' }])

    // The answer got lost and it is asked again: what the new one did since stays.
    await keepTelegramBots(next.host, next.update, next.bot(), sent)
    expect(next.host.stateStore.getOffset(ID)).toBe(12)
    await forgetMovedTelegramBots(lifecycleOf(old.host), 'bot-scout', [ID])
    expect(await old.host.credentialStore.getBot(ID)).toBeNull()
    expect(await next.host.credentialStore.getBot(ID)).not.toBeNull()
  }
)

// Who may write to the one that comes second would have to be added again by hand.
it('keeps the people of each of two Telegram bots', async () => {
  const [old, next] = [await computer('old'), await computer('new')]
  const members = [ID, '777002'].map((workspaceId) => ({
    id: '9',
    name: 'Cleo',
    source: 'telegram' as const,
    workspaceId
  }))
  await next.update('', () => ({ members }))
  await old.host.attachBot(CREDENTIAL)
  const [sent] = await telegramBotsToMove(old.host, 'bot-scout', false)
  const second = { ...CREDENTIAL, telegramBotId: '777002', botToken: TOKEN.replace(ID, '777002') }
  const both = [sent!, { credential: second }]
  expect(await keepTelegramBots(next.host, next.update, next.bot(), both)).toEqual([ID, '777002'])
  expect(next.bot().telegramBots?.map((each) => each.telegramBotId)).toEqual([ID, '777002'])
  expect(next.bot().members).toEqual(members)
})

// Its own people would lose it, and its messages would go to the bot that came.
it('takes no Telegram bot that another bot connects to meanwhile, and leaves no half move', async () => {
  const next = await computer('new')
  const second = { ...CREDENTIAL, telegramBotId: '777002', botToken: TOKEN.replace(ID, '777002') }
  const both = [{ credential: CREDENTIAL }, { credential: second }]
  const owner = async () => (await next.host.credentialStore.getBot('777002'))?.botId
  // From an earlier stay: nothing listens to it, and it has a place and a person of its own.
  const older = { ...CREDENTIAL, ownerUserId: '4', installationId: 'earlier' }
  const place = (updateOffset: number) =>
    JSON.stringify({ version: 1, bots: { [ID]: { ...emptyTelegramBotState(), updateOffset } } })
  await next.host.credentialStore.saveBot(older)
  await next.host.stateStore.restoreBot(ID, place(5))
  const { credentialStore, poller, stateStore } = next.host
  const now = () => [
    stateStore.getOffset(ID),
    poller.getState(ID),
    next.host.getCredential(ID),
    next.bot().telegramBots ?? []
  ]
  const coming = [{ credential: CREDENTIAL, state: place(9) }, both[1]!]
  const save = credentialStore.saveBot.bind(credentialStore)
  const saving = vi.spyOn(credentialStore, 'saveBot')
  saving.mockImplementationOnce(save).mockRejectedValueOnce(new Error('disk full'))
  await expect(keepTelegramBots(next.host, next.update, next.bot(), coming)).rejects.toThrow('disk')
  expect(now()).toEqual([5, 'disconnected', null, []])
  expect(await credentialStore.listBots()).toEqual([older])
  const broken = () => Promise.reject(new Error('disk full'))
  await expect(keepTelegramBots(next.host, broken, next.bot(), coming)).rejects.toThrow('disk')
  expect(now()).toEqual([5, 'disconnected', null, []])
  await next.host.attachBot(older)
  await expect(keepTelegramBots(next.host, broken, next.bot(), coming)).rejects.toThrow('disk')
  expect(next.host.getCredential(ID)).toMatchObject({ ownerUserId: '4' })
  expect([stateStore.getOffset(ID), poller.getState(ID)]).toEqual([
    5,
    expect.not.stringMatching('disconnected')
  ])

  // The disk fails while that is put back, too.
  saving.mockImplementationOnce(save).mockRejectedValue(new Error('disk full'))
  const flushing = vi.spyOn(stateStore, 'flush')
  const fails: typeof next.update = async () => {
    flushing.mockRejectedValue(new Error('disk full'))
    throw new Error('disk full')
  }
  const one = [{ credential: CREDENTIAL, state: place(9) }]
  await expect(keepTelegramBots(next.host, fails, next.bot(), one)).rejects.toThrow('disk')
  expect(next.host.getCredential(ID)).toMatchObject({ ownerUserId: '4' })
  expect([stateStore.getOffset(ID), poller.getState(ID)]).toEqual([
    5,
    expect.not.stringMatching('disconnected')
  ])
  saving.mockRestore()
  flushing.mockRestore()
  await next.host.credentialStore.saveBot(older)

  const theirs = { ...second, botId: 'bot-robin' }
  const taking = commitTelegramLink(next.host, async () => {}, theirs, undefined)
  expect(await keepTelegramBots(next.host, next.update, next.bot(), both)).toEqual([ID])
  await taking
  expect(await owner()).toBe('bot-robin')
  expect(next.bot().telegramBots?.map((each) => each.telegramBotId)).toEqual([ID])
})

// The old computer deletes it once it hears that it was kept here.
it('keeps the sign-in when Telegram is switched off just as it starts to listen', async () => {
  const next = await computer('new')
  const live = vi.spyOn(next.host, 'isLive')
  const update: typeof next.update = async (botId, edit) => {
    await next.update(botId, edit)
    live.mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValue(false)
  }
  const sent = [{ credential: CREDENTIAL }]
  expect(await keepTelegramBots(next.host, update, next.bot(), sent)).toEqual([ID])
  expect(await next.host.credentialStore.getBot(ID)).toMatchObject({ botToken: TOKEN })
})

// Its token would be on neither computer.
it('stays on the old computer when the bot has no room for it on the new one', async () => {
  const [old, next] = [await computer('old'), await computer('new')]
  const full = Array.from({ length: 8 }, (_, n) => ({
    telegramBotId: String(n + 1),
    botUsername: 'other_bot'
  }))
  await next.update('', () => ({ telegramBots: full }))
  await old.host.attachBot(CREDENTIAL)
  old.host.leaveBot('bot-scout')
  const sent = await telegramBotsToMove(old.host, 'bot-scout', false)
  const kept = await keepTelegramBots(next.host, next.update, next.bot(), sent)
  await forgetMovedTelegramBots(lifecycleOf(old.host), 'bot-scout', kept)
  expect(kept).toEqual([])
  expect(await old.host.credentialStore.getBot(ID)).not.toBeNull()
})

// Else it would answer from both as soon as Telegram is on again there.
it('is forgotten on the old computer also while Telegram is off there', async () => {
  const old = await computer('old')
  await old.host.attachBot(CREDENTIAL)
  old.host.leaveBot('bot-scout')
  await forgetMovedTelegramBots(lifecycleOf(null), 'bot-scout', [ID])
  expect(await old.host.credentialStore.getBot(ID)).toBeNull()
})

// The person may have got a new token since the bot left here.
it('takes the place of an older copy that the new computer still has', async () => {
  const [old, next] = [await computer('old'), await computer('new')]
  await next.host.credentialStore.saveBot({ ...CREDENTIAL, ownerUserId: '4' })
  await old.host.attachBot(CREDENTIAL)
  const sent = await telegramBotsToMove(old.host, 'bot-scout', false)
  await keepTelegramBots(next.host, next.update, next.bot(), sent)
  expect((await next.host.credentialStore.getBot(ID))?.ownerUserId).toBe('5')
})
