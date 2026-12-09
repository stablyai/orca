import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { crc32, deflateSync } from 'node:zlib'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as z from 'zod'
import { botSlackIconLook } from '../../shared/bots/bot-slack-icon'
import { makeTestBot } from '../bots/bot.test-fixture'
import { localBotHomeFilesystem } from '../bots/bot-home'
import {
  readBotSlackIcon,
  readBotSlackIconShown,
  writeBotSlackIcon,
  writeBotSlackIconShown
} from '../bots/bot-slack-icon-store'
import { BotSlackIconShownRecords } from '../bots/bot-slack-icon-shown'
import { BotAvatarSync } from './bot-avatar-sync'
import type { ConnectorResult } from './connector-cloud-request'

let home: string | null = null

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const framed = Buffer.alloc(12 + data.length)
  framed.writeUInt32BE(data.length, 0)
  body.copy(framed, 4)
  framed.writeUInt32BE(crc32(body), 8 + data.length)
  return framed
}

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
    home = null
  }
})

function shownIn(folder: string): { shownRecords: BotSlackIconShownRecords } {
  return {
    shownRecords: new BotSlackIconShownRecords({
      read: (botId) => readBotSlackIconShown(localBotHomeFilesystem, folder, botId),
      write: (botId, shown) => writeBotSlackIconShown(localBotHomeFilesystem, folder, botId, shown),
      exists: () => true
    })
  }
}

it('retries unknown_bot immediately after PUT /hello succeeds for both plain and drawn Discord avatars', async () => {
  vi.useFakeTimers()
  try {
    home = await mkdtemp(join(tmpdir(), 'bot-slack-icon-'))
    const folder = home
    const mascotBot = makeTestBot({
      id: 'agent-mascot',
      avatar: 'mascot:A1',
      slack: null,
      github: null,
      discordServers: [{ guildId: '200000000000000001', guildName: 'Alpha Server' }]
    })
    const drawnBot = makeTestBot({
      id: 'agent-drawn',
      avatar: 'mascot:G1',
      avatarColor: '#1f2126',
      avatarOutfit: 'hard-hat',
      slack: null,
      github: null,
      discordServers: [{ guildId: '200000000000000001', guildName: 'Alpha Server' }]
    })
    const drawnPng = squarePng(512)
    await writeBotSlackIcon(
      localBotHomeFilesystem,
      folder,
      drawnBot.id,
      botSlackIconLook(drawnBot)!,
      drawnPng
    )

    let registered = false
    const attempts: { path: string; ok: boolean }[] = []
    const sync = new BotAvatarSync({
      bots: {
        enabled: () => true,
        list: () => [mascotBot, drawnBot],
        readAvatarImage: async () => null,
        slackIcons: {
          ...shownIn(folder),
          read: async (id) =>
            readBotSlackIcon(
              localBotHomeFilesystem,
              folder,
              id === drawnBot.id ? drawnBot : mascotBot
            )
        }
      },
      cloud: () => ({
        knownAccount: () => 'acct-1',
        call: async <T extends z.ZodType>(
          path: string,
          _body: unknown,
          schema: T
        ): Promise<ConnectorResult<z.infer<T>>> => {
          if (!registered) {
            attempts.push({ path, ok: false })
            return { ok: false, status: 404, error: 'unknown_bot', retryAfterMs: null }
          }
          attempts.push({ path, ok: true })
          return { ok: true, value: schema.parse(undefined) }
        }
      })
    })

    // First pass races ahead of PUT /hello -> both get 404 unknown_bot (mascot enters 60s backoff,
    // drawn icon enters owed-refused).
    sync.changed()
    await vi.waitFor(() => expect(attempts).toHaveLength(2))
    expect(attempts.every((entry) => !entry.ok)).toBe(true)

    // PUT /hello commits and invokes helloAnswered -> sync.changed() retries both immediately
    // without advancing the 60s timer.
    registered = true
    sync.changed()
    await vi.waitFor(() => expect(attempts).toHaveLength(4))
    expect(attempts.slice(2)).toEqual([
      { path: `/v1/connector/bots/${mascotBot.id}/avatar`, ok: true },
      { path: `/v1/connector/bots/${drawnBot.id}/avatar`, ok: true }
    ])
  } finally {
    vi.useRealTimers()
  }
})

it('immediately resends when an in-flight avatar upload returns unknown_bot after PUT /hello succeeds', async () => {
  const discordBot = makeTestBot({
    id: 'agent-inflight',
    avatar: 'mascot:A1',
    slack: null,
    github: null,
    discordServers: [{ guildId: '200000000000000002', guildName: 'Beta Server' }]
  })
  let releaseFirst = (): void => {}
  const firstHeld = new Promise<void>((resolve) => (releaseFirst = resolve))
  let calls = 0
  const sync = new BotAvatarSync({
    bots: {
      enabled: () => true,
      list: () => [discordBot],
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
      knownAccount: () => 'acct-1',
      call: async <T extends z.ZodType>(
        _path: string,
        _body: unknown,
        schema: T
      ): Promise<ConnectorResult<z.infer<T>>> => {
        calls += 1
        if (calls === 1) {
          await firstHeld
          return { ok: false, status: 404, error: 'unknown_bot', retryAfterMs: null }
        }
        return { ok: true, value: schema.parse(undefined) }
      }
    })
  })

  sync.changed()
  await vi.waitFor(() => expect(calls).toBe(1))
  // PUT /hello finishes while the first avatar upload is still in flight.
  sync.changed()
  releaseFirst()
  await vi.waitFor(() => expect(calls).toBe(2))
})
