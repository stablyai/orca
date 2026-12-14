import { describe, expect, it, vi } from 'vitest'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { TELEGRAM_MAX_CAPTION_CHARS } from './telegram-format'
import { prepareInboundTelegramMessage, sendReplyDocument } from './telegram-media'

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
      const { text } = await prepareInboundTelegramMessage({
        client,
        message,
        target: { chatId: 5001, kind: 'dm' },
        parts: ['see attached'],
        claimNotices,
        saveFile: async () => '/never/saved'
      })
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
    const { text } = await prepareInboundTelegramMessage({
      client,
      message: {
        message_id: 11,
        date: 1_700_000_000,
        chat: { id: 5001, type: 'private' },
        video: { file_id: 'big-video', file_unique_id: 'v', file_size: 21 * 1024 * 1024 }
      },
      target: { chatId: 5001, kind: 'dm' },
      parts: [],
      claimNotices: async () => true,
      saveFile: async () => '/never/saved'
    })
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
})
