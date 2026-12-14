// Telegram files reach the turn through the shared inbound attachment owner: single-write storage,
// path lines, and structural inline images without re-parsing user text.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { collectAskerImages } from '../external-conversations/connector-asker-images'
import { connectorTurnImages } from '../external-conversations/connector-turn-images'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { prepareInboundTelegramMessage } from './telegram-media'

const BOT_ID = '100001001'
const TOKEN = [BOT_ID, `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(64).fill(7)])
const PDF = Uint8Array.from(Buffer.from('%PDF-1.7 invented test file'))

describe('Telegram files for the turn', () => {
  const cleanups: (() => unknown)[] = []
  afterEach(async () => {
    setAgentSessionAttachmentStore(null)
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
    const store = new AgentSessionAttachmentStore(dir, { hasSession: () => true })
    const storeSpy = vi.spyOn(store, 'storeFile')
    setAgentSessionAttachmentStore(store)
    const client = new TelegramBotApiClient({ token: TOKEN, apiBaseUrl })
    const receive = (message: Parameters<typeof prepareInboundTelegramMessage>[0]['message']) =>
      prepareInboundTelegramMessage({
        client,
        message,
        target: { chatId: 5001, kind: 'dm' },
        parts: [message.caption],
        claimNotices: async () => true,
        agent: 'claude'
      })
    return { fake, dir, storeSpy, receive }
  }

  it('saves a PDF and a photo once each, lists their local paths, and hands the photo inline to the turn', async () => {
    const { fake, dir, storeSpy, receive } = await setup()
    fake.addDownloadableFile(TOKEN, 'AgAD-photo_1', 'photos/file_1.jpg', PNG)
    fake.addDownloadableFile(TOKEN, 'BQAD-doc_2', 'documents/file_2.pdf', PDF)
    const { text, images } = await receive({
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
    expect(images).toHaveLength(1)
    const photoPath = images[0]!
    expect(photoPath.endsWith('photo-10.png')).toBe(true)
    expect(Uint8Array.from(readFileSync(photoPath))).toEqual(PNG)

    const lines = text.split('\n')
    expect(lines.slice(0, 3)).toEqual([
      'what is wrong here?',
      '',
      `[image: photo-10.png (image/png, ${PNG.byteLength} bytes), saved at ${photoPath}]`
    ])
    const pdfMatch = /^\[file: report\.pdf \(application\/pdf, \d+ bytes\), saved at (.+)\]$/.exec(
      lines[3] ?? ''
    )
    expect(pdfMatch).not.toBeNull()
    expect(Uint8Array.from(readFileSync(pdfMatch![1]!))).toEqual(PDF)
    expect(text).not.toContain(TOKEN)

    // Single-write invariant: connectorTurnImages does NOT re-read or write Telegram images a second time.
    const turnImages = connectorTurnImages({ cloud: () => null })
    expect(
      await turnImages({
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
    ).toEqual([])
    expect(storeSpy).toHaveBeenCalledTimes(2)
    expect(readdirSync(dir)).toHaveLength(2)
  })

  it('saves an ordinary Telegram video and includes its file path in the request', async () => {
    const { fake, receive } = await setup()
    const bytes = Uint8Array.from([0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70])
    fake.addDownloadableFile(TOKEN, 'test-video', 'videos/file_4.mp4', bytes)
    const { text, images } = await receive({
      message_id: 12,
      date: 1_700_000_000,
      chat: { id: 5001, type: 'private' },
      video: { file_id: 'test-video', file_unique_id: 'v4' }
    })
    const match = /^\[file: video-12\.mp4 \(video\/mp4, 8 bytes\), saved at (.+)\]$/.exec(text)
    expect(match).not.toBeNull()
    expect(Uint8Array.from(readFileSync(match![1]!))).toEqual(bytes)
    expect(images).toEqual([])
  })

  it('passes a video labelled with an image MIME type as a file, not an image', async () => {
    const { fake, receive } = await setup()
    fake.addDownloadableFile(TOKEN, 'test-video-png', 'videos/file_5.mp4', PNG)
    const { text, images } = await receive({
      message_id: 13,
      date: 1_700_000_000,
      chat: { id: 5001, type: 'private' },
      video: { file_id: 'test-video-png', file_unique_id: 'v5', mime_type: 'image/png' }
    })
    expect(text).toMatch(
      new RegExp(`^\\[file: video-13\\.mp4 \\(video/mp4, ${PNG.length} bytes\\), saved at .+\\]$`)
    )
    expect(images).toEqual([])
  })

  it('keeps a file whose name has a line break on one line, so the turn still gets it', async () => {
    const { fake, receive } = await setup()
    fake.addDownloadableFile(TOKEN, 'BQAD-img_3', 'documents/file_3.png', PNG)
    const { text, images } = await receive({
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
    expect(images).toHaveLength(1)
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
})
