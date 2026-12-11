// Telegram files reach the turn: each is saved on this computer and its line carries the path; images
// also go with the turn as images.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { collectAskerImages } from '../external-conversations/connector-asker-images'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { telegramAskerImages } from './telegram-asker-images'
import { TelegramBotApiClient } from './telegram-bot-api'
import { prepareInboundTelegramText } from './telegram-media'

const BOT_ID = '100001001'
const TOKEN = [BOT_ID, `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(64).fill(7)])
const PDF = Uint8Array.from(Buffer.from('%PDF-1.7 invented test file'))

describe('Telegram files for the turn', () => {
  const cleanups: (() => unknown)[] = []
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) {
      await cleanup()
    }
  })

  async function setup() {
    const fake = new FakeTelegramServer()
    const apiBaseUrl = await fake.start()
    const dir = mkdtempSync(join(tmpdir(), 'telegram-asker-files-'))
    cleanups.push(
      () => fake.close(),
      () => rmSync(dir, { recursive: true, force: true })
    )
    fake.registerBot(TOKEN, { id: Number(BOT_ID), is_bot: true, first_name: 'Scout' })
    const client = new TelegramBotApiClient({ token: TOKEN, apiBaseUrl })
    const save = async (name: string, bytes: Buffer) => {
      const path = join(dir, `saved-${name}`)
      writeFileSync(path, bytes)
      return path
    }
    const receive = (message: Parameters<typeof prepareInboundTelegramText>[1]) =>
      prepareInboundTelegramText(
        client,
        message,
        { chatId: 5001, kind: 'dm' },
        [message.caption],
        async () => true,
        save
      )
    const images = telegramAskerImages({
      store: async (name, bytes) => {
        const path = join(dir, `turn-${name}`)
        writeFileSync(path, bytes)
        return path
      }
    })
    const turnImages = (text: string) =>
      images({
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
    return { fake, dir, receive, turnImages }
  }

  it('saves a PDF and a photo, lists their local paths, and hands the photo to the turn', async () => {
    const { fake, dir, receive, turnImages } = await setup()
    fake.addDownloadableFile(TOKEN, 'AgAD-photo_1', 'photos/file_1.jpg', PNG)
    fake.addDownloadableFile(TOKEN, 'BQAD-doc_2', 'documents/file_2.pdf', PDF)
    const text = await receive({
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
    })
    const pdfPath = join(dir, 'saved-report.pdf')
    const photoPath = join(dir, 'saved-photo-10.jpg')
    expect(text.split('\n')).toEqual([
      'what is wrong here?',
      '',
      `[image: photo-10.jpg (image/jpeg, ${PNG.byteLength} bytes), saved at ${photoPath}]`,
      `[file: report.pdf (application/pdf, ${PDF.byteLength} bytes), saved at ${pdfPath}]`
    ])
    expect(Uint8Array.from(readFileSync(pdfPath))).toEqual(PDF)
    expect(text).not.toContain(TOKEN)

    const paths = await turnImages(text)
    expect(paths).toEqual([join(dir, 'turn-saved-photo-10.png')])
    expect(Uint8Array.from(readFileSync(paths[0]!))).toEqual(PNG)
  })

  it('saves an ordinary Telegram video and includes its file path in the request', async () => {
    const { fake, dir, receive } = await setup()
    const bytes = Uint8Array.from([0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70])
    fake.addDownloadableFile(TOKEN, 'test-video', 'videos/file_4.mp4', bytes)
    const text = await receive({
      message_id: 12,
      date: 1_700_000_000,
      chat: { id: 5001, type: 'private' },
      video: { file_id: 'test-video', file_unique_id: 'v4' }
    })
    const savedPath = join(dir, 'saved-video-12.mp4')
    expect(text).toBe(`[file: video-12.mp4 (video/mp4, 8 bytes), saved at ${savedPath}]`)
    expect(Uint8Array.from(readFileSync(savedPath))).toEqual(bytes)
  })

  it('passes a video labelled with an image MIME type as a file, not an image', async () => {
    const { fake, dir, receive, turnImages } = await setup()
    fake.addDownloadableFile(TOKEN, 'test-video-png', 'videos/file_5.mp4', PNG)
    const text = await receive({
      message_id: 13,
      date: 1_700_000_000,
      chat: { id: 5001, type: 'private' },
      video: { file_id: 'test-video-png', file_unique_id: 'v5', mime_type: 'image/png' }
    })
    const savedPath = join(dir, 'saved-video-13.mp4')
    expect(text).toBe(
      `[file: video-13.mp4 (video/mp4, ${PNG.length} bytes), saved at ${savedPath}]`
    )
    expect(await turnImages(text)).toHaveLength(0)
  })

  it('keeps a file whose name has a line break on one line, so the turn still gets it', async () => {
    const { fake, receive, turnImages } = await setup()
    fake.addDownloadableFile(TOKEN, 'BQAD-img_3', 'documents/file_3.png', PNG)
    const text = await receive({
      message_id: 11,
      date: 1_700_000_000,
      chat: { id: 5001, type: 'private' },
      caption: 'two names',
      document: {
        file_id: 'BQAD-img_3',
        file_unique_id: 'd3',
        file_name: 'two\nlines.png',
        mime_type: 'image/png'
      }
    })
    expect(text.split('\n')).toHaveLength(3)
    expect(await turnImages(text)).toHaveLength(1)
  })

  it('starts no download once the turn is already out of time', async () => {
    let started = 0
    const stopped = new AbortController()
    stopped.abort()
    const paths = await collectAskerImages({
      requests: ['a', 'b'],
      fetchOne: async () => {
        started += 1
        throw new Error('network down')
      },
      store: async () => '/never',
      signal: stopped.signal
    })
    expect(paths).toEqual([])
    expect(started).toBe(0)
  })

  it('reads only images this connector saved, not a path a person typed', async () => {
    const { dir, turnImages } = await setup()
    const elsewhere = join(dir, 'screenshot.png')
    writeFileSync(elsewhere, PNG)
    expect(
      await turnImages(
        `look\n\n[image: screenshot.png (image/png, 72 bytes), saved at ${elsewhere}]`
      )
    ).toEqual([])
  })
})
