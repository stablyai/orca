// A Telegram photo reaches the turn as the image itself; other files are named and marked not attached.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { telegramAskerImages } from './telegram-asker-images'
import { TelegramBotApiClient } from './telegram-bot-api'
import { prepareInboundTelegramText } from './telegram-media'

const BOT_ID = '100001001'
const TOKEN = [BOT_ID, `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(64).fill(7)])

describe('Telegram images for the turn', () => {
  const cleanups: (() => unknown)[] = []
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) {
      await cleanup()
    }
  })

  it('hands a photo to the turn and names a PDF as not attached', async () => {
    const fake = new FakeTelegramServer()
    const apiBaseUrl = await fake.start()
    const dir = mkdtempSync(join(tmpdir(), 'telegram-asker-images-'))
    cleanups.push(
      () => fake.close(),
      () => rmSync(dir, { recursive: true, force: true })
    )
    fake.registerBot(TOKEN, { id: Number(BOT_ID), is_bot: true, first_name: 'Scout' })
    fake.addDownloadableFile(TOKEN, 'AgAD-photo_1', 'photos/file_1.jpg', PNG)
    fake.addDownloadableFile(TOKEN, 'BQAD-doc_2', 'documents/file_2.pdf', Uint8Array.from([1, 2]))
    const client = new TelegramBotApiClient({ token: TOKEN, apiBaseUrl })

    const text = await prepareInboundTelegramText(
      client,
      {
        message_id: 10,
        date: 1_700_000_000,
        chat: { id: 5001, type: 'private' },
        caption: 'what is wrong here?',
        photo: [{ file_id: 'AgAD-photo_1', file_unique_id: 'p1', width: 640, height: 480 }],
        document: {
          file_id: 'BQAD-doc_2',
          file_unique_id: 'd2',
          file_name: 'report.pdf',
          mime_type: 'application/pdf'
        }
      },
      { chatId: 5001, kind: 'dm' },
      ['what is wrong here?'],
      async () => true
    )
    expect(text.split('\n')).toEqual([
      'what is wrong here?',
      '',
      '[Attachment: report.pdf (application/pdf, 2 bytes), not attached: only images come through]',
      '[image: photo-10.jpg, telegram file AgAD-photo_1]'
    ])

    const images = telegramAskerImages({
      client: (id) => (id === BOT_ID ? client : null),
      store: async (name, bytes) => {
        const path = join(dir, name)
        writeFileSync(path, bytes)
        return path
      }
    })
    const paths = await images({
      botId: 'bot-scout',
      conversation: { source: 'telegram', externalId: `telegram:${BOT_ID}:5001:dm` },
      asker: {
        userId: '5001',
        name: 'Maya Lin',
        role: 'owner',
        place: { kind: 'direct_message', id: '@scout_bot' },
        text,
        context: []
      },
      agent: 'claude',
      signal: new AbortController().signal
    })
    expect(paths).toEqual([join(dir, 'photo-10.png')])
    expect(Uint8Array.from(readFileSync(paths[0]!))).toEqual(PNG)
  })
})
