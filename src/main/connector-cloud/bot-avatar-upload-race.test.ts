import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as z from 'zod'
import type { Bot } from '../../shared/bot-types'
import type { ConnectorResult } from './connector-cloud-request'
import { botSlackIconLook } from '../../shared/bots/bot-slack-icon'
import { localBotHomeFilesystem } from '../bots/bot-home'
import {
  readBotSlackIcon,
  readBotSlackIconShown,
  writeBotSlackIcon,
  writeBotSlackIconShown
} from '../bots/bot-slack-icon-store'
import { BotSlackIconShownRecords } from '../bots/bot-slack-icon-shown'
import { BotAvatarSync } from './bot-avatar-sync'
import { squarePng, shownIn } from './bot-avatar-sync.test-fixture'

let home: string | null = null
afterEach(async () => {
  if (home) {
    await rm(home, { recursive: true, force: true })
  }
})

it('sends only drawings of the latest look through every edit, a plain look included', async () => {
  home = await mkdtemp(join(tmpdir(), 'bot-slack-icon-'))
  const folder = home
  let bot: Pick<
    Bot,
    'id' | 'folderWorkspaceId' | 'avatar' | 'avatarColor' | 'avatarOutfit' | 'slack' | 'github'
  > = {
    id: 'bot-1',
    folderWorkspaceId: 'home-1',
    avatar: 'mascot:G1',
    avatarColor: '#3a3f4b',
    avatarOutfit: 'reviewer',
    slack: { appId: 'A1', teamId: 'T1' },
    github: null
  }
  const sent: { kind: string; png?: string }[] = []
  const held: (() => void)[] = []
  let hold = true
  let reads = 0
  const records = shownIn(folder)
  let currentSend = Promise.resolve()
  const confirming = records.shownRecords.confirming.bind(records.shownRecords)
  vi.spyOn(records.shownRecords, 'confirming').mockImplementation((send) => {
    currentSend = send
    confirming(send)
  })
  let nextSend = Promise.withResolvers<void>()
  const sync = new BotAvatarSync({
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
      knownAccount: () => 'acct-1',
      call: async <T extends z.ZodType>(
        _path: string,
        body: unknown,
        schema: T
      ): Promise<ConnectorResult<z.infer<T>>> => {
        if (
          !body ||
          typeof body !== 'object' ||
          !('kind' in body) ||
          typeof body.kind !== 'string'
        ) {
          throw new Error('invalid avatar request')
        }
        sent.push({
          kind: body.kind,
          png: 'png' in body && typeof body.png === 'string' ? body.png : undefined
        })
        const started = nextSend
        nextSend = Promise.withResolvers<void>()
        // Each upload stays out until the next edit lands, so every edit crosses one in flight.
        if (hold) {
          const release = Promise.withResolvers<void>()
          held.push(release.resolve)
          started.resolve()
          await release.promise
        }
        started.resolve()
        return { ok: true, value: schema.parse(undefined) }
      }
    })
  })
  const draw = async (size: number): Promise<Buffer> => {
    const png = squarePng(size)
    await writeBotSlackIcon(localBotHomeFilesystem, folder, bot.id, botSlackIconLook(bot)!, png)
    sync.iconStored(bot.id)
    return png
  }
  // Reviewer on dark, then the outfit off, the default tile, and white, each saved while the last send is out.
  const firstSend = nextSend.promise
  await draw(512)
  sync.changed()
  await firstSend
  expect(held).toHaveLength(1)
  for (const [edit, size] of [
    [{ avatarOutfit: null }, 520],
    [{ avatarColor: null }, 530],
    [{ avatarColor: '#ffffff' }, 540]
  ] as const) {
    const before = sent.length
    bot = { ...bot, ...edit }
    sync.changed()
    await draw(size)
    const started = nextSend.promise
    held.shift()?.()
    await started
    expect(sent.length).toBeGreaterThan(before)
  }
  held.splice(0).forEach((release) => release())
  await currentSend
  await records.shownRecords.settled()
  expect(sent.at(-1)?.png).toBe(squarePng(540).toString('base64'))

  // With nothing in flight, the write goes before the window draws its look: Slack keeps the last drawing.
  hold = false
  const before = reads
  bot = { ...bot, avatarOutfit: 'reviewer' }
  sync.changed()
  await currentSend
  expect(reads).toBeGreaterThan(before)
  await draw(550)
  await currentSend
  await records.shownRecords.settled()
  expect(sent.at(-1)?.png).toBe(squarePng(550).toString('base64'))
  // The mascot id would have Slack show the cloud's older art: only drawings ever go.
  expect(sent.some((body) => body.kind === 'mascot')).toBe(false)
})

it('keeps no record for a drawing another account may have taken, and keeps it through a sign-out', async () => {
  home = await mkdtemp(join(tmpdir(), 'bot-slack-icon-'))
  const folder = home
  const bot = {
    id: 'bot-1',
    folderWorkspaceId: 'home-1',
    avatar: 'mascot:A1',
    avatarColor: '#1f2126',
    avatarOutfit: null,
    slack: { appId: 'A1', teamId: 'T1' },
    github: null
  }
  await writeBotSlackIcon(
    localBotHomeFilesystem,
    folder,
    bot.id,
    botSlackIconLook(bot)!,
    squarePng(512)
  )
  for (const [during, kept] of [
    ['acct-2', false],
    [null, true]
  ] as const) {
    let account: string | null = 'acct-1'
    const icons = shownIn(folder)
    await writeBotSlackIconShown(localBotHomeFilesystem, folder, bot.id, null)
    const sync = new BotAvatarSync({
      bots: {
        enabled: () => true,
        list: () => [bot],
        readAvatarImage: async () => null,
        slackIcons: { ...icons, read: () => readBotSlackIcon(localBotHomeFilesystem, folder, bot) }
      },
      cloud: () => ({
        knownAccount: () => account,
        call: async <T extends z.ZodType>(
          _path: string,
          _body: unknown,
          schema: T
        ): Promise<ConnectorResult<z.infer<T>>> => {
          // Another account signs in, or the host signs out or fences for quit, while the upload is out.
          account = during
          return { ok: true, value: schema.parse(undefined) }
        }
      })
    })
    sync.changed()
    await icons.shownRecords.finalSave()
    const shown = await readBotSlackIconShown(localBotHomeFilesystem, folder, bot.id)
    expect(shown !== null).toBe(kept)
  }
})

it('sends again to an account that signed in while an upload was out', async () => {
  const bot = {
    id: 'bot-1',
    folderWorkspaceId: 'home-1',
    avatar: 'mascot:A1',
    avatarColor: null,
    avatarOutfit: null,
    slack: { appId: 'A1', teamId: 'T1' },
    github: null
  }
  let account = 'acct-1'
  const sentAs: string[] = []
  let answer = (): void => {}
  const sync = new BotAvatarSync({
    bots: {
      enabled: () => true,
      list: () => [bot],
      readAvatarImage: async () => null,
      slackIcons: {
        shownRecords: new BotSlackIconShownRecords({
          read: async () => null,
          write: async () => {},
          exists: () => true
        }),
        read: async () => null
      }
    },
    cloud: () => ({
      knownAccount: () => account,
      call: async <T extends z.ZodType>(
        _path: string,
        _body: unknown,
        schema: T
      ): Promise<ConnectorResult<z.infer<T>>> => {
        sentAs.push(account)
        if (sentAs.length === 1) {
          await new Promise<void>((resolve) => (answer = resolve))
        }
        return { ok: true, value: schema.parse(undefined) }
      }
    })
  })
  sync.changed()
  await vi.waitFor(() => expect(sentAs).toEqual(['acct-1']))
  account = 'acct-2'
  sync.retryOwed('signedIn')
  answer()
  await vi.waitFor(() => expect(sentAs).toEqual(['acct-1', 'acct-2']))
})
