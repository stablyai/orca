import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { crc32, deflateSync } from 'node:zlib'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as z from 'zod'
import type { ConnectorResult } from './connector-cloud-request'
import { botSlackIconLook } from '../../shared/bots/connectors/bot-slack-icon'
import { localBotHomeFilesystem } from '../bots/workspaces/bot-home'
import {
  readBotSlackIcon,
  readBotSlackIconShown,
  writeBotSlackIcon,
  writeBotSlackIconShown
} from '../bots/connectors/bot-slack-icon-store'
import { BotSlackIconShownRecords } from '../bots/connectors/bot-slack-icon-shown'
import { BotAvatarSync } from './bot-avatar-sync'

let home: string | null = null

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const framed = Buffer.alloc(12 + data.length)
  framed.writeUInt32BE(data.length, 0)
  body.copy(framed, 4)
  framed.writeUInt32BE(crc32(body), 8 + data.length)
  return framed
}

// A real, blank square PNG: what a window's drawing is to the store; its size tells drawings apart.
function squarePng(size: number): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header.set([8, 6, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc(size * (1 + size * 4)))),
    chunk('IEND', Buffer.alloc(0))
  ])
}

afterEach(async () => {
  if (home) {
    await rm(home, { recursive: true, force: true })
  }
})

// The real record of what the cloud last took, kept beside the drawings, so a new sync reads it as a restart does.
function shownIn(folder: string): { shownRecords: BotSlackIconShownRecords } {
  return {
    shownRecords: new BotSlackIconShownRecords({
      read: (botId) => readBotSlackIconShown(localBotHomeFilesystem, folder, botId),
      write: (botId, shown) => writeBotSlackIconShown(localBotHomeFilesystem, folder, botId, shown),
      exists: () => true
    })
  }
}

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

it('sends a picture again to another account as it signs in, never again to the same one or while signed out', async () => {
  const bot = {
    id: 'bot-1',
    folderWorkspaceId: 'home-1',
    avatar: 'mascot:A1',
    avatarColor: null,
    avatarOutfit: null,
    slack: { appId: 'A1', teamId: 'T1' },
    github: null
  }
  let account: string | null = 'acct-1'
  const sentAs: (string | null)[] = []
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
        return { ok: true, value: schema.parse(undefined) }
      }
    })
  })
  sync.changed()
  await vi.waitFor(() => expect(sentAs).toEqual(['acct-1']))
  // Signed out, a bot write sends nothing again.
  account = null
  sync.changed()
  await new Promise((resolve) => setImmediate(resolve))
  expect(sentAs).toEqual(['acct-1'])
  // Another account's sign-in sends it, with no bot write.
  account = 'acct-2'
  sync.retryOwed('signedIn')
  await vi.waitFor(() => expect(sentAs).toEqual(['acct-1', 'acct-2']))
  sync.changed()
  sync.retryOwed('signedIn')
  await new Promise((resolve) => setImmediate(resolve))
  expect(sentAs).toEqual(['acct-1', 'acct-2'])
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
