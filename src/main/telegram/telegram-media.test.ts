import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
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
        { telegramBotId: '800303', chatId: 5001, kind: 'dm' },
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
      { telegramBotId: '800303', chatId: 5001, kind: 'dm' },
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

  async function startMediaHarness(opts?: { fetchFn?: typeof fetch; failFirstStarts?: number }) {
    const fake = new FakeTelegramServer()
    const baseUrl = await fake.start()
    const dir = mkdtempSync(join(tmpdir(), 'telegram-media-order-'))
    const store = new AgentSessionAttachmentStore(dir, { hasSession: () => true })
    setAgentSessionAttachmentStore(store)
    const botId = '800303'
    const token = [botId, `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
    fake.registerBot(token, {
      id: Number(botId),
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_order_bot'
    })
    fake.addDownloadableFile(token, 'photo-1', 'photos/1.png', png)
    let remainingFailures = opts?.failFirstStarts ?? 0
    let startAttempts = 0
    const delivered: {
      id: string
      externalId: string
      prompt: string
      images: string[]
      context: readonly { text: string }[]
    }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double for seam delivery order
    const seam = {
      receipts: { known: () => false },
      watch: () => () => {},
      linkedChat: () => null,
      start: async (
        _h: unknown,
        key: { externalId: string },
        id: string,
        input: {
          prompt: string
          images?: string[]
          asker?: { context?: readonly { text: string }[] }
        }
      ) => {
        startAttempts += 1
        if (remainingFailures > 0) {
          remainingFailures -= 1
          throw new Error('transient host hiccup')
        }
        delivered.push({
          id,
          externalId: key.externalId,
          prompt: input.prompt,
          images: input.images ?? [],
          context: input.asker?.context ?? []
        })
        return { initial: { outcome: 'accepted' } }
      }
    } as unknown as ExternalConversationSeam
    const bot = makeTestBot({ id: 'bot-scout', name: 'Scout' })
    const statePath = join(dir, 'state.json')
    const credPath = join(dir, 'bots.enc')
    const stateStore = new TelegramStateStore(statePath)
    const host = new TelegramHostService({
      userDataPath: dir,
      getBots: () => [bot],
      seam: () => seam,
      host: () => ({}),
      credentialStore: new TelegramCredentialStore(credPath),
      stateStore,
      apiBaseUrl: baseUrl,
      fetchFn: opts?.fetchFn,
      now: () => 1_700_000_000_000,
      isEnabled: () => true
    })
    await host.start()
    await host.attachBot({
      telegramBotId: botId,
      botToken: token,
      botUsername: 'scout_order_bot',
      botName: 'Scout',
      botId: bot.id,
      ownerUserId: '5001',
      ownerName: 'Maya',
      canReadAllGroupMessages: true,
      updatedAt: '2026-01-01T00:00:00.000Z'
    })
    const cleanup = async (extraHosts: TelegramHostService[] = []) => {
      for (const h of [host, ...extraHosts]) {
        h.stop()
        await h.poller.stopAll()
      }
      await stateStore.flush().catch(() => undefined)
      setAgentSessionAttachmentStore(null)
      await fake.close()
      rmSync(dir, { recursive: true, force: true })
    }
    return {
      fake,
      baseUrl,
      dir,
      botId,
      token,
      png,
      bot,
      seam,
      delivered,
      getStartAttempts: () => startAttempts,
      stateStore,
      statePath,
      credPath,
      host,
      cleanup
    }
  }

  it('delivers a photo before a following text message in the same poll and across polls', async () => {
    let gateDownload = false
    let markDownloadStarted!: () => void
    let releaseDownload!: () => void
    const downloadStarted = new Promise<void>((r) => {
      markDownloadStarted = r
    })
    const downloadGate = new Promise<void>((r) => {
      releaseDownload = r
    })
    const fetchFn: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (gateDownload && url.includes('/file/bot')) {
        gateDownload = false
        markDownloadStarted()
        await downloadGate
      }
      return fetch(input, init)
    }
    const h = await startMediaHarness({ fetchFn })
    try {
      // Same poll: photo followed immediately by instruction text.
      h.fake.pushUpdate(h.token, {
        update_id: 1,
        message: {
          message_id: 21,
          date: 1_700_000_000,
          chat: { id: 5001, type: 'private' },
          from: { id: 5001, is_bot: false, first_name: 'Maya' },
          photo: [
            {
              file_id: 'photo-1',
              file_unique_id: 'u1',
              width: 10,
              height: 10,
              file_size: h.png.byteLength
            }
          ]
        }
      })
      h.fake.pushUpdate(h.token, {
        update_id: 2,
        message: {
          message_id: 22,
          date: 1_700_000_000,
          chat: { id: 5001, type: 'private' },
          from: { id: 5001, is_bot: false, first_name: 'Maya' },
          text: 'review this'
        }
      })
      await vi.waitFor(() => expect(h.delivered).toHaveLength(2), { timeout: 3_000 })
      expect(h.delivered[0]!.images).toHaveLength(1)
      expect(h.delivered[1]!.prompt).toBe('review this')
      expect(h.delivered[1]!.images).toHaveLength(0)

      // Across polls: hold download in flight while follow-up text arrives for the next poll.
      gateDownload = true
      h.fake.pushUpdate(h.token, {
        update_id: 3,
        message: {
          message_id: 23,
          date: 1_700_000_001,
          chat: { id: 5001, type: 'private' },
          from: { id: 5001, is_bot: false, first_name: 'Maya' },
          photo: [
            {
              file_id: 'photo-1',
              file_unique_id: 'u1',
              width: 10,
              height: 10,
              file_size: h.png.byteLength
            }
          ]
        }
      })
      await downloadStarted
      h.fake.pushUpdate(h.token, {
        update_id: 4,
        message: {
          message_id: 24,
          date: 1_700_000_001,
          chat: { id: 5001, type: 'private' },
          from: { id: 5001, is_bot: false, first_name: 'Maya' },
          text: 'summarize this too'
        }
      })
      // Round-trip the fake server so an unblocked poller would have delivered update 4 first.
      await fetch(`${h.baseUrl}/bot${h.token}/getMe`, { method: 'POST', body: '{}' })
      releaseDownload()
      await vi.waitFor(() => expect(h.delivered).toHaveLength(4), { timeout: 3_000 })
      expect(h.delivered[2]!.images).toHaveLength(1)
      expect(h.delivered[3]!.prompt).toBe('summarize this too')
      expect(h.delivered[3]!.images).toHaveLength(0)
    } finally {
      releaseDownload()
      await h.cleanup()
    }
  })

  it('keeps the offset behind an aborted mid-download photo and redelivers it on the next start', async () => {
    let downloadStarted!: () => void
    const started = new Promise<void>((r) => {
      downloadStarted = r
    })
    let stallFirstDownload = true
    const fetchFn: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (stallFirstDownload && url.includes('/file/bot')) {
        stallFirstDownload = false
        downloadStarted()
        await new Promise<never>((_resolve, reject) => {
          const onAbort = () => reject(init?.signal?.reason ?? new Error('aborted'))
          if (init?.signal?.aborted) {
            onAbort()
          } else {
            init?.signal?.addEventListener('abort', onAbort, { once: true })
          }
        })
      }
      return fetch(input, init)
    }
    const h = await startMediaHarness({ fetchFn })
    let restarted: TelegramHostService | undefined
    try {
      h.fake.pushUpdate(h.token, {
        update_id: 50,
        message: {
          message_id: 301,
          date: 1_700_000_000,
          chat: { id: 5001, type: 'private' },
          from: { id: 5001, is_bot: false, first_name: 'Maya' },
          caption: 'check this spec',
          photo: [
            {
              file_id: 'photo-1',
              file_unique_id: 'u1',
              width: 10,
              height: 10,
              file_size: h.png.byteLength
            }
          ]
        }
      })
      await started
      // Flush seenMessages to disk before stop() to verify abort releases the persisted claim too.
      await h.stateStore.flush()

      h.host.stop()
      await h.host.poller.stopAll()
      await h.stateStore.flush()

      expect(h.delivered).toHaveLength(0)
      expect(h.stateStore.getOffset(h.botId)).toBeLessThanOrEqual(50)
      const persisted = JSON.parse(readFileSync(h.statePath, 'utf8'))
      expect(persisted.bots[h.botId].updateOffset).toBeLessThanOrEqual(50)
      expect(persisted.bots[h.botId].seenMessages['u:50']).toBeUndefined()
      expect(persisted.bots[h.botId].seenMessages['m:5001:301']).toBeUndefined()
      expect(h.fake.recordedCalls.filter((c) => c.method === 'sendMessage')).toHaveLength(0)

      restarted = new TelegramHostService({
        userDataPath: h.dir,
        getBots: () => [h.bot],
        seam: () => h.seam,
        host: () => ({}),
        credentialStore: new TelegramCredentialStore(h.credPath),
        stateStore: new TelegramStateStore(h.statePath),
        apiBaseUrl: h.baseUrl,
        now: () => 1_700_000_000_000,
        isEnabled: () => true
      })
      await restarted.start()
      await vi.waitFor(() => expect(h.delivered).toHaveLength(1), { timeout: 3_000 })
      expect(h.delivered[0]!.prompt).toContain('check this spec')
      expect(h.delivered[0]!.images).toHaveLength(1)
    } finally {
      await h.cleanup(restarted ? [restarted] : [])
    }
  })

  it('preserves topic and recent context when retrying a forum-topic photo after a failed dispatch', async () => {
    const h = await startMediaHarness({ failFirstStarts: 1 })
    try {
      h.fake.pushUpdate(h.token, {
        update_id: 60,
        message: {
          message_id: 401,
          date: 1_700_000_000,
          chat: { id: -100500, type: 'supergroup', is_forum: true, title: 'Design' },
          from: { id: 5001, is_bot: false, first_name: 'Maya' },
          is_topic_message: true,
          message_thread_id: 77,
          text: 'earlier context in topic'
        }
      })
      h.fake.pushUpdate(h.token, {
        update_id: 61,
        message: {
          message_id: 402,
          date: 1_700_000_001,
          chat: { id: -100500, type: 'supergroup', is_forum: true, title: 'Design' },
          from: { id: 5001, is_bot: false, first_name: 'Maya' },
          is_topic_message: true,
          message_thread_id: 77,
          caption: '@scout_order_bot check this',
          photo: [
            {
              file_id: 'photo-1',
              file_unique_id: 'u1',
              width: 10,
              height: 10,
              file_size: h.png.byteLength
            }
          ]
        }
      })
      await vi.waitFor(() => expect(h.delivered).toHaveLength(1), { timeout: 3_000 })
      expect(h.getStartAttempts()).toBe(2)
      expect(h.delivered[0]!.externalId).toBe(`telegram:${h.botId}:-100500:topic:77`)
      expect(h.delivered[0]!.images).toHaveLength(1)
      expect(h.delivered[0]!.context.map((item) => item.text)).toContain('earlier context in topic')
    } finally {
      await h.cleanup()
    }
  })
})
