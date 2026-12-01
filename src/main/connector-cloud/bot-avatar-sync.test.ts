import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as z from 'zod'
import type { Bot } from '../../shared/bot-types'
import type { ConnectorResult } from './connector-cloud-request'
import { botSlackIconLook } from '../../shared/bots/bot-slack-icon'
import { makeTestBot } from '../bots/bot.test-fixture'
import { localBotHomeFilesystem } from '../bots/bot-home'
import { BotSlackIcons, readBotSlackIcon, writeBotSlackIcon } from '../bots/bot-slack-icon-store'
import { BotAvatarSync } from './bot-avatar-sync'
import { chunk, squarePng, shownIn } from './bot-avatar-sync.test-fixture'

let home: string | null = null
afterEach(async () => {
  if (home) {
    await rm(home, { recursive: true, force: true })
  }
})

it('publishes a compatible icon until the preferred drawing is available, then keeps the preferred one', async () => {
  home = await mkdtemp(join(tmpdir(), 'bot-slack-icon-'))
  const folder = home
  const bot = makeTestBot({
    avatar: 'mascot:G1',
    avatarColor: '#ffffff',
    avatarOutfit: 'hard-hat',
    slack: { appId: 'A1', teamId: 'T1' }
  })
  const icons = new BotSlackIcons({
    filesystem: localBotHomeFilesystem,
    root: () => folder,
    bot: () => bot,
    enabled: () => true,
    serialize: (work) => work()
  })
  const sent: unknown[] = []
  const sync = new BotAvatarSync({
    bots: {
      enabled: () => true,
      list: () => [bot],
      readAvatarImage: async () => null,
      slackIcons: icons
    },
    cloud: () => ({
      knownAccount: () => 'account',
      call: async <T extends z.ZodType>(
        _path: string,
        body: unknown,
        schema: T
      ): Promise<ConnectorResult<z.infer<T>>> => {
        sent.push(body)
        return { ok: true, value: schema.parse(undefined) }
      }
    })
  })
  const stop = icons.onStored((id) => sync.iconStored(id))
  try {
    const oldLook = 'v1-G1-ffffff-hard-hat'
    const newLook = 'v2-G1-ffffff-hard-hat'
    const oldPng = squarePng(512)
    const newPng = squarePng(520)
    expect(await icons.wanted(bot.id, oldLook)).toEqual({ current: true, wanted: true })
    expect(await icons.store(bot.id, oldLook, oldPng)).toBe(true)
    await vi.waitFor(() =>
      expect(sent.at(-1)).toMatchObject({ kind: 'upload', png: oldPng.toString('base64') })
    )
    expect(await icons.wanted(bot.id, newLook)).toEqual({ current: true, wanted: true })
    expect(await icons.store(bot.id, newLook, newPng)).toBe(true)
    expect(await icons.wanted(bot.id, oldLook)).toEqual({ current: true, wanted: false })
    expect(await icons.store(bot.id, oldLook, oldPng)).toBe(true)
    expect(await icons.store(bot.id, 'v1-G1-plain-hard-hat', oldPng)).toBe(false)
    await vi.waitFor(() =>
      expect(sent.at(-1)).toMatchObject({ kind: 'upload', png: newPng.toString('base64') })
    )
    expect(await icons.read(bot.id)).toEqual({ look: newLook, png: newPng })
  } finally {
    stop()
    await icons.shownRecords.finalSave()
  }
})

it('sends a drawn icon only for the look the bot has now, and the mascot id only before any drawing', async () => {
  home = await mkdtemp(join(tmpdir(), 'bot-slack-icon-'))
  const folder = home
  let bot: Pick<
    Bot,
    'id' | 'folderWorkspaceId' | 'avatar' | 'avatarColor' | 'avatarOutfit' | 'slack' | 'github'
  > = {
    id: 'bot-1',
    folderWorkspaceId: 'home-1',
    avatar: 'mascot:A1',
    avatarColor: '#1f2126',
    avatarOutfit: null,
    slack: { appId: 'A1', teamId: 'T1' },
    github: null
  }
  const sent: unknown[] = []
  let reads = 0
  let account = 'acct-1'
  let records = shownIn(folder)
  const start = (): BotAvatarSync =>
    new BotAvatarSync({
      bots: {
        enabled: () => true,
        list: () => [bot],
        readAvatarImage: async () => null,
        slackIcons: {
          ...records,
          read: async () => {
            const icon = await readBotSlackIcon(localBotHomeFilesystem, folder, bot)
            reads += 1
            return icon
          }
        }
      },
      cloud: () => ({
        knownAccount: () => account,
        call: async <T extends z.ZodType>(
          _path: string,
          body: unknown,
          schema: T
        ): Promise<ConnectorResult<z.infer<T>>> => {
          sent.push(body)
          return { ok: true, value: schema.parse(undefined) }
        }
      })
    })
  let sync = start()

  sync.changed()
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]).toEqual({ v: 1, kind: 'mascot', id: 'A1' })

  const drawn = squarePng(512)
  await writeBotSlackIcon(localBotHomeFilesystem, folder, bot.id, botSlackIconLook(bot)!, drawn)
  sync.iconStored(bot.id)
  await vi.waitFor(() => expect(sent).toHaveLength(2))
  expect(sent[1]).toMatchObject({ v: 1, kind: 'upload', png: drawn.toString('base64') })

  // A new outfit not drawn yet: neither the old look's icon nor the mascot id (older art) goes.
  const before = reads
  bot = { ...bot, avatarOutfit: 'party' }
  sync.changed()
  await vi.waitFor(() => expect(reads).toBeGreaterThan(before))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(sent).toHaveLength(2)
  const party = squarePng(520)
  await writeBotSlackIcon(localBotHomeFilesystem, folder, bot.id, botSlackIconLook(bot)!, party)
  sync.iconStored(bot.id)
  await vi.waitFor(() => expect(sent).toHaveLength(3))
  expect(sent[2]).toMatchObject({ v: 1, kind: 'upload', png: party.toString('base64') })

  // Quit after a look's save, before its drawing: the restarted host still leaves the last drawing.
  await records.shownRecords.finalSave()
  // finalSave has a production quit deadline; this restart fixture requires the actual disk receipt.
  await records.shownRecords.settled()
  records = shownIn(folder)
  sync = start()
  const restarted = reads
  bot = { ...bot, avatarOutfit: 'reviewer' }
  sync.changed()
  await vi.waitFor(() => expect(reads).toBeGreaterThan(restarted))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(sent).toHaveLength(3)
  await writeBotSlackIcon(localBotHomeFilesystem, folder, bot.id, botSlackIconLook(bot)!, party)
  sync.iconStored(bot.id)
  await vi.waitFor(() => expect(sent).toHaveLength(4))

  // Another mascot not drawn yet: Slack gets that mascot, not the old one's drawing.
  bot = { ...bot, avatar: 'mascot:G1' }
  sync.changed()
  await vi.waitFor(() => expect(sent).toHaveLength(5))
  expect(sent[4]).toEqual({ v: 1, kind: 'mascot', id: 'G1' })
  await writeBotSlackIcon(localBotHomeFilesystem, folder, bot.id, botSlackIconLook(bot)!, drawn)
  sync.iconStored(bot.id)
  await vi.waitFor(() => expect(sent).toHaveLength(6))

  // A drawing another account's cloud took never holds this one's picture back.
  account = 'acct-2'
  bot = { ...bot, avatarOutfit: null }
  sync.changed()
  await vi.waitFor(() => expect(sent).toHaveLength(7))
  expect(sent[6]).toEqual({ v: 1, kind: 'mascot', id: 'G1' })
})

it('reads an icon cut short by a crash as none, so it is drawn again', async () => {
  home = await mkdtemp(join(tmpdir(), 'bot-slack-icon-'))
  const bot = { id: 'bot-1', avatar: 'mascot:A1', avatarColor: '#1f2126', avatarOutfit: null }
  const look = botSlackIconLook(bot)!
  await writeBotSlackIcon(
    localBotHomeFilesystem,
    home,
    bot.id,
    look,
    squarePng(512).subarray(0, 40)
  )
  expect(await readBotSlackIcon(localBotHomeFilesystem, home, bot)).toBeNull()
  const png = squarePng(512)
  const noPixels = Buffer.concat([png.subarray(0, 33), png.subarray(-12)])
  await writeBotSlackIcon(localBotHomeFilesystem, home, bot.id, look, noPixels)
  expect(await readBotSlackIcon(localBotHomeFilesystem, home, bot)).toBeNull()
  const badPixels = Buffer.concat([
    png.subarray(0, 33),
    chunk('IDAT', Buffer.from('not deflated')),
    png.subarray(-12)
  ])
  await writeBotSlackIcon(localBotHomeFilesystem, home, bot.id, look, badPixels)
  expect(await readBotSlackIcon(localBotHomeFilesystem, home, bot)).toBeNull()
  await writeBotSlackIcon(localBotHomeFilesystem, home, bot.id, look, squarePng(512))
  expect(await readBotSlackIcon(localBotHomeFilesystem, home, bot)).not.toBeNull()
})
