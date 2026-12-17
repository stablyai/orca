import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramCredentialStore } from './telegram-credential-store'
import { TELEGRAM_MAX_CAPTION_CHARS } from './telegram-format'
import { TelegramHostService } from './telegram-host-service'
import { prepareInboundTelegramText, sendReplyDocument } from './telegram-media'
import { TelegramStateStore } from './telegram-state-store'

function fakeClient() {
  const sendMessage = vi.fn(async () => ({ message_id: 1 }))
  const sendDocument = vi.fn(async (_params: { caption?: string }) => ({ message_id: 2 }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the two send methods are exercised
  const client = { sendMessage, sendDocument } as unknown as TelegramBotApiClient
  return { client, sendMessage, sendDocument }
}

describe('telegram media', () => {
  it('names a file over 20 MB as not attached, and posts the skip notice once however often its update is retried', async () => {
    const { client, sendMessage } = fakeClient()
    const message = {
      message_id: 10,
      date: 1_700_000_000,
      chat: { id: 5001, type: 'private' as const },
      caption: 'see attached',
      document: { file_id: 'big', file_unique_id: 'u', file_size: 25 * 1024 * 1024 }
    }
    const claimed = new Set<string>()
    const claimNotices = async () => !claimed.has('n') && Boolean(claimed.add('n'))
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const { text } = await prepareInboundTelegramText(
        client,
        message,
        { chatId: 5001, kind: 'dm' },
        ['see attached'],
        claimNotices
      )
      expect(text).toBe(
        'see attached\n\n[file: file-10 (application/octet-stream, 26214400 bytes), not attached: over the 20 MB limit]'
      )
    }
    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Skipped file-10 (over the 20 MB limit).' })
    )
  })

  it('skips a video over 20 MB with the oversized notice, without asking Telegram for it', async () => {
    const { client, sendMessage } = fakeClient()
    const { text } = await prepareInboundTelegramText(
      client,
      {
        message_id: 11,
        date: 1_700_000_000,
        chat: { id: 5001, type: 'private' },
        video: { file_id: 'big-video', file_unique_id: 'v', file_size: 21 * 1024 * 1024 }
      },
      { chatId: 5001, kind: 'dm' },
      [],
      async () => true
    )
    expect(text).toBe(
      '[file: video-11.mp4 (video/mp4, 22020096 bytes), not attached: over the 20 MB limit]'
    )
    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Skipped video-11.mp4 (over the 20 MB limit).' })
    )
  })

  it('keeps the whole footer and no cut entity in a reply.md caption', async () => {
    const { client, sendDocument } = fakeClient()
    const footer = '\n\n<i>Scout</i>'
    const markdown = `${'&'.repeat(105)}${'a'.repeat(13_000)}`
    await sendReplyDocument({ client, target: { chatId: -100500 }, markdown }, footer, undefined, 7)
    const caption = sendDocument.mock.calls[0]![0].caption ?? ''
    expect(caption.length).toBeLessThanOrEqual(TELEGRAM_MAX_CAPTION_CHARS)
    expect(caption.endsWith(footer)).toBe(true)
    expect(caption.slice(0, -footer.length)).toMatch(/^(?:&amp;)+a*…$/)
  })

  it('retries an offloaded photo message on transient delivery failure and releases the claim on exhaustion', async () => {
    const fake = new FakeTelegramServer()
    const baseUrl = await fake.start()
    const dir = mkdtempSync(join(tmpdir(), 'telegram-media-retry-'))
    const botId = '800303'
    const token = [botId, `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
    fake.registerBot(token, {
      id: Number(botId),
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_retry_bot'
    })
    fake.addDownloadableFile(token, 'photo-1', 'photos/1.png', Buffer.from([137, 80, 78, 71]))
    let failCount = 1
    let attempts = 0
    const delivered: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double for seam delivery retry
    const seam = {
      receipts: { known: () => false },
      watch: () => () => {},
      linkedChat: () => null,
      start: async (_h: unknown, _k: unknown, _id: string, input: { prompt: string }) => {
        attempts += 1
        if (failCount > 0) {
          failCount -= 1
          throw new Error('transient host hiccup')
        }
        delivered.push(input.prompt)
        return { initial: { outcome: 'accepted' } }
      }
    } as unknown as ExternalConversationSeam
    const bot = makeTestBot({ id: 'bot-scout', name: 'Scout' })
    const stateStore = new TelegramStateStore(join(dir, 'state.json'))
    const host = new TelegramHostService({
      userDataPath: dir,
      getBots: () => [bot],
      seam: () => seam,
      host: () => ({}),
      credentialStore: new TelegramCredentialStore(join(dir, 'bots.enc')),
      stateStore,
      apiBaseUrl: baseUrl,
      now: () => 1_700_000_000_000,
      isEnabled: () => true
    })
    const releaseSpy = vi.spyOn(host.router, 'release')
    try {
      await host.start()
      await host.attachBot({
        telegramBotId: botId,
        botToken: token,
        botUsername: 'scout_retry_bot',
        botName: 'Scout',
        botId: bot.id,
        ownerUserId: '5001',
        ownerName: 'Maya',
        canReadAllGroupMessages: true,
        updatedAt: '2026-01-01T00:00:00.000Z'
      })
      fake.pushUpdate(token, {
        update_id: 1,
        message: {
          message_id: 21,
          date: 1_700_000_000,
          chat: { id: 5001, type: 'private' },
          from: { id: 5001, is_bot: false, first_name: 'Maya' },
          caption: 'check this photo',
          photo: [{ file_id: 'photo-1', file_unique_id: 'u1', width: 10, height: 10, file_size: 4 }]
        }
      })
      await vi.waitFor(() => expect(delivered).toHaveLength(1), { timeout: 3_000 })
      expect(attempts).toBe(2)
      expect(releaseSpy).toHaveBeenCalledTimes(1)
      expect(delivered[0]).toContain('check this photo')

      // Exhausting all 3 attempts stops retrying and leaves the claim released.
      attempts = 0
      failCount = 10
      fake.pushUpdate(token, {
        update_id: 2,
        message: {
          message_id: 22,
          date: 1_700_000_001,
          chat: { id: 5001, type: 'private' },
          from: { id: 5001, is_bot: false, first_name: 'Maya' },
          caption: 'always failing photo',
          photo: [{ file_id: 'photo-1', file_unique_id: 'u1', width: 10, height: 10, file_size: 4 }]
        }
      })
      await vi.waitFor(() => expect(attempts).toBe(3), { timeout: 3_000 })
      await vi.waitFor(() => expect(releaseSpy).toHaveBeenCalledTimes(4), { timeout: 3_000 })
    } finally {
      host.stop()
      await host.poller.stopAll()
      await stateStore.flush().catch(() => undefined)
      await fake.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
