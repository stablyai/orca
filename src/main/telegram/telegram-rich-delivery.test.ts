import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import type { TelegramConversationTarget } from './telegram-addressing'
import { TelegramApiError } from './telegram-api-types'
import { TelegramBotApiClient } from './telegram-bot-api'
import { deliverTelegramAnswer } from './telegram-bridge-delivery'
import {
  chunkTelegramHtml,
  markdownToTelegramHtml,
  TELEGRAM_MAX_MESSAGE_CHARS
} from './telegram-format'
import { TELEGRAM_RICH_MAX_CHARS } from './telegram-rich-format'
import { TelegramStateStore } from './telegram-state-store'

const BOT_ID = '100001001'
const TOKEN = `${BOT_ID}:TEST_ONLY_rich_${'r'.repeat(20)}`
const TABLE_MD = '| Service | State |\n| --- | --- |\n| API | Healthy |'

async function createRig() {
  const dir = mkdtempSync(join(tmpdir(), 'orca-tg-rich-'))
  const fake = new FakeTelegramServer()
  const baseUrl = await fake.start()
  fake.registerBot(TOKEN, {
    id: Number(BOT_ID),
    is_bot: true,
    first_name: 'Scout',
    username: 'scout_rich_bot'
  })
  const client = new TelegramBotApiClient({ token: TOKEN, apiBaseUrl: baseUrl })
  const stateStore = new TelegramStateStore(join(dir, 'state.json'))
  return {
    fake,
    client,
    stateStore,
    cleanup: async () => {
      await stateStore.flush().catch(() => undefined)
      await fake.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

describe('Telegram Rich Message delivery & fallback', () => {
  const cleanups: (() => Promise<void>)[] = []

  afterEach(async () => {
    vi.restoreAllMocks()
    while (cleanups.length > 0) {
      await cleanups.pop()!()
    }
  })

  it('sends tables via sendRichMessage and preserves private-chat footer & quote-reply rules', async () => {
    const rig = await createRig()
    cleanups.push(rig.cleanup)

    const cases: {
      target: TelegramConversationTarget
      expectFooter: boolean
      expectReply: boolean
      expectedThreadId?: number
    }[] = [
      {
        target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
        expectFooter: false,
        expectReply: false
      },
      {
        target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'topic', threadId: 77 },
        expectFooter: false,
        expectReply: false,
        expectedThreadId: 77
      },
      {
        target: { telegramBotId: BOT_ID, chatId: -100999, kind: 'topic', threadId: 200 },
        expectFooter: true,
        expectReply: true,
        expectedThreadId: 200
      }
    ]

    for (const c of cases) {
      const before = rig.fake.recordedCalls.length
      const sent = await deliverTelegramAnswer({
        client: rig.client,
        stateStore: rig.stateStore,
        externalId: `ext:${c.target.chatId}:${c.expectedThreadId ?? 0}`,
        target: c.target,
        markdown: TABLE_MD,
        botName: 'Scout',
        replyToMessageId: 42,
        durationSec: 4
      })
      expect(sent).toHaveLength(1)
      const calls = rig.fake.recordedCalls.slice(before)
      expect(calls.map((call) => call.method)).toEqual(['sendRichMessage'])
      const body = calls[0]!.body
      expect(body.message_thread_id).toBe(c.expectedThreadId)
      expect(body.reply_parameters).toEqual(
        c.expectReply ? { message_id: 42, allow_sending_without_reply: true } : undefined
      )
      const rawRich = body.rich_message
      const blocks =
        typeof rawRich === 'object' &&
        rawRich !== null &&
        'blocks' in rawRich &&
        Array.isArray(rawRich.blocks)
          ? rawRich.blocks
          : []
      expect(blocks[0]).toMatchObject({ type: 'table' })
      const footer = blocks.find(
        (b: unknown) => typeof b === 'object' && b !== null && 'type' in b && b.type === 'footer'
      )
      expect(footer).toEqual(c.expectFooter ? { type: 'footer', text: 'Scout · 4s' } : undefined)
    }
  })

  it('falls back transparently to HTML cards when sendRichMessage is rejected (400 / 404)', async () => {
    const rig = await createRig()
    cleanups.push(rig.cleanup)
    await rig.stateStore.bindThread(BOT_ID, {
      conversationId: 'ext:group:fallback',
      botId: 'bot-scout',
      chatId: -100500,
      kind: 'chain',
      rootMessageId: 10,
      messageIds: [10],
      updatedAt: 1
    })
    rig.fake.injectNextError(TOKEN, 'sendRichMessage', {
      status: 400,
      errorCode: 400,
      description: 'Bad Request: RICH_MESSAGE_INVALID'
    })

    const sent = await deliverTelegramAnswer({
      client: rig.client,
      stateStore: rig.stateStore,
      externalId: 'ext:group:fallback',
      target: { telegramBotId: BOT_ID, chatId: -100500, kind: 'chain', rootMessageId: 10 },
      markdown: TABLE_MD,
      botName: 'Scout'
    })
    expect(sent).toHaveLength(1)
    expect(rig.fake.recordedCalls.map((c) => c.method)).toEqual(['sendRichMessage', 'sendMessage'])
    expect(String(rig.fake.recordedCalls[1]!.body.text)).toContain('• <b>API</b>\n  State: Healthy')
    expect(
      rig.stateStore.findThreadByReply(BOT_ID, -100500, sent[0]!.message_id)?.conversationId
    ).toBe('ext:group:fallback')
  })

  it('falls back to reply.md when a >12 KB structured reply is rejected by sendRichMessage, and skips sendRichMessage above 32 KB', async () => {
    const rig = await createRig()
    cleanups.push(rig.cleanup)

    const structured15Kb = Array.from(
      { length: 20 },
      (_, i) => `## Section ${i + 1}\n\n- ${'structured report line '.repeat(35).trim()}`
    ).join('\n\n')
    expect(Buffer.byteLength(structured15Kb, 'utf8')).toBeGreaterThan(12 * 1024)
    expect(structured15Kb.length).toBeLessThan(TELEGRAM_RICH_MAX_CHARS)

    rig.fake.injectNextError(TOKEN, 'sendRichMessage', {
      status: 404,
      errorCode: 404,
      description: 'Not Found'
    })
    const fallbackSent = await deliverTelegramAnswer({
      client: rig.client,
      stateStore: rig.stateStore,
      externalId: 'ext:dm:fallback-doc',
      target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
      markdown: structured15Kb,
      botName: 'Scout'
    })
    expect(fallbackSent).toHaveLength(1)
    expect(rig.fake.recordedCalls.map((c) => c.method)).toEqual(['sendRichMessage', 'sendDocument'])
    expect(rig.fake.recordedCalls[1]!.rawBody?.toString('utf8')).toContain('filename="reply.md"')

    const beforeHuge = rig.fake.recordedCalls.length
    const huge35Kb = `# Huge Report\n\n${'a'.repeat(TELEGRAM_RICH_MAX_CHARS + 2000)}`
    const hugeSent = await deliverTelegramAnswer({
      client: rig.client,
      stateStore: rig.stateStore,
      externalId: 'ext:dm:huge-doc',
      target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
      markdown: huge35Kb,
      botName: 'Scout'
    })
    expect(hugeSent).toHaveLength(1)
    expect(rig.fake.recordedCalls.slice(beforeHuge).map((c) => c.method)).toEqual(['sendDocument'])

    const beforeLossy = rig.fake.recordedCalls.length
    const lossyReport = [
      '| Col1 | Col2 |',
      '| --- | --- |',
      '| keep1 | keep2 | EXTRA_CELL_MUST_NOT_BE_DROPPED |',
      '',
      'Detail line.\n'.repeat(1100)
    ].join('\n')
    const lossySent = await deliverTelegramAnswer({
      client: rig.client,
      stateStore: rig.stateStore,
      externalId: 'ext:dm:lossy-table-doc',
      target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
      markdown: lossyReport,
      botName: 'Scout'
    })
    expect(lossySent).toHaveLength(1)
    const lossyCalls = rig.fake.recordedCalls.slice(beforeLossy)
    expect(lossyCalls.map((c) => c.method)).toEqual(['sendDocument'])
    expect(lossyCalls[0]!.rawBody?.toString('utf8')).toContain('EXTRA_CELL_MUST_NOT_BE_DROPPED')

    // 100,000 inline code spans must fall back cleanly to reply.md without throwing RangeError.
    const beforeSpans = rig.fake.recordedCalls.length
    const manySpansSent = await deliverTelegramAnswer({
      client: rig.client,
      stateStore: rig.stateStore,
      externalId: 'ext:dm:many-code-spans',
      target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
      markdown: `# Code\n\n${'`a` '.repeat(100_000)}`,
      botName: 'Scout'
    })
    expect(manySpansSent).toHaveLength(1)
    expect(rig.fake.recordedCalls.slice(beforeSpans).map((c) => c.method)).toEqual(['sendDocument'])

    // HTTP 413 from sendRichMessage must fall back transparently to legacy reply.md / HTML delivery.
    const before413 = rig.fake.recordedCalls.length
    rig.fake.injectNextError(TOKEN, 'sendRichMessage', {
      status: 413,
      errorCode: 413,
      description: 'Request Entity Too Large'
    })
    const fallback413 = await deliverTelegramAnswer({
      client: rig.client,
      stateStore: rig.stateStore,
      externalId: 'ext:dm:413-fallback',
      target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
      markdown: structured15Kb,
      botName: 'Scout'
    })
    expect(fallback413).toHaveLength(1)
    expect(rig.fake.recordedCalls.slice(before413).map((c) => c.method)).toEqual([
      'sendRichMessage',
      'sendDocument'
    ])
  })

  it('handles migrate_to_chat_id on sendRichMessage and propagates 429 rate limits without fallback', async () => {
    const rig = await createRig()
    cleanups.push(rig.cleanup)

    rig.fake.injectNextError(TOKEN, 'sendRichMessage', {
      status: 400,
      errorCode: 400,
      description: 'Bad Request: group chat was upgraded to a supergroup chat',
      migrateToChatId: -100777888
    })
    const migrated = await deliverTelegramAnswer({
      client: rig.client,
      stateStore: rig.stateStore,
      externalId: 'ext:group:migrated',
      target: { telegramBotId: BOT_ID, chatId: -555, kind: 'chain', rootMessageId: 12 },
      markdown: TABLE_MD,
      botName: 'Scout',
      replyToMessageId: 12
    })
    expect(migrated).toHaveLength(1)
    expect(
      rig.fake.recordedCalls.map((c) => [c.method, c.body.chat_id, c.body.reply_parameters])
    ).toEqual([
      ['sendRichMessage', -555, { message_id: 12, allow_sending_without_reply: true }],
      ['sendRichMessage', -100777888, undefined]
    ])

    rig.fake.injectNextError(TOKEN, 'sendRichMessage', {
      status: 429,
      errorCode: 429,
      description: 'Too Many Requests: retry after 5',
      retryAfterSec: 5
    })
    const err = await deliverTelegramAnswer({
      client: rig.client,
      stateStore: rig.stateStore,
      externalId: 'ext:dm:429',
      target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
      markdown: TABLE_MD,
      botName: 'Scout'
    }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(TelegramApiError)
    if (err instanceof TelegramApiError) {
      expect(err.kind).toBe('rate_limit')
    }
    expect(rig.fake.recordedCalls.filter((c) => c.method === 'sendMessage')).toHaveLength(0)
  })

  it('records accepted send progress before thread tracking so state-read failures never repost', async () => {
    const rig = await createRig()
    cleanups.push(rig.cleanup)
    let sentChunks = 0
    const addToThread = vi
      .spyOn(rig.stateStore, 'addMessageToThread')
      .mockRejectedValueOnce(new Error('state read failed'))

    await expect(
      deliverTelegramAnswer({
        client: rig.client,
        stateStore: rig.stateStore,
        externalId: 'ext:dm:state-failure',
        target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
        markdown: TABLE_MD,
        botName: 'Scout',
        onChunkSent: (count = 1) => {
          sentChunks += count
        }
      })
    ).rejects.toThrow('state read failed')
    expect(rig.fake.recordedCalls.map((c) => c.method)).toEqual(['sendRichMessage'])
    expect(sentChunks).toBe(1)

    const retried = await deliverTelegramAnswer({
      client: rig.client,
      stateStore: rig.stateStore,
      externalId: 'ext:dm:state-failure',
      target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
      markdown: TABLE_MD,
      botName: 'Scout',
      fromChunk: sentChunks
    })
    expect(retried).toEqual([])
    expect(rig.fake.recordedCalls.map((c) => c.method)).toEqual(['sendRichMessage'])
    expect(addToThread).toHaveBeenCalledTimes(1)
  })

  it('records accepted reply.md progress before thread tracking so state-read failures never repost', async () => {
    const rig = await createRig()
    cleanups.push(rig.cleanup)
    const structured15Kb = Array.from(
      { length: 20 },
      (_, i) => `## Section ${i + 1}\n\n- ${'structured report line '.repeat(35).trim()}`
    ).join('\n\n')
    rig.fake.injectNextError(TOKEN, 'sendRichMessage', {
      status: 404,
      errorCode: 404,
      description: 'Not Found'
    })
    let sentChunks = 0
    const addToThread = vi
      .spyOn(rig.stateStore, 'addMessageToThread')
      .mockRejectedValueOnce(new Error('state read failed'))

    await expect(
      deliverTelegramAnswer({
        client: rig.client,
        stateStore: rig.stateStore,
        externalId: 'ext:dm:doc-state-failure',
        target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
        markdown: structured15Kb,
        botName: 'Scout',
        onChunkSent: (count = 1) => {
          sentChunks += count
        }
      })
    ).rejects.toThrow('state read failed')
    expect(rig.fake.recordedCalls.map((c) => c.method)).toEqual(['sendRichMessage', 'sendDocument'])
    expect(sentChunks).toBeGreaterThan(1)

    const retried = await deliverTelegramAnswer({
      client: rig.client,
      stateStore: rig.stateStore,
      externalId: 'ext:dm:doc-state-failure',
      target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
      markdown: structured15Kb,
      botName: 'Scout',
      fromChunk: sentChunks
    })
    expect(retried).toEqual([])
    expect(rig.fake.recordedCalls.map((c) => c.method)).toEqual(['sendRichMessage', 'sendDocument'])
    expect(addToThread).toHaveBeenCalledTimes(1)
  })

  it('falls back on HTTP 405 but propagates 429 and 401 with fallback-eligible body error_code', async () => {
    const rig = await createRig()
    cleanups.push(rig.cleanup)

    rig.fake.injectNextError(TOKEN, 'sendRichMessage', {
      status: 405,
      errorCode: 405,
      description: 'Method Not Allowed'
    })
    const sent = await deliverTelegramAnswer({
      client: rig.client,
      stateStore: rig.stateStore,
      externalId: 'ext:dm:405-fallback',
      target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
      markdown: TABLE_MD,
      botName: 'Scout'
    })
    expect(sent).toHaveLength(1)
    expect(rig.fake.recordedCalls.map((c) => c.method)).toEqual(['sendRichMessage', 'sendMessage'])

    const before429 = rig.fake.recordedCalls.length
    rig.fake.injectNextError(TOKEN, 'sendRichMessage', {
      status: 429,
      errorCode: 400,
      description: 'Too Many Requests: retry after 5',
      retryAfterSec: 5
    })
    const err429 = await deliverTelegramAnswer({
      client: rig.client,
      stateStore: rig.stateStore,
      externalId: 'ext:dm:429-mismatch',
      target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
      markdown: TABLE_MD,
      botName: 'Scout'
    }).catch((error: unknown) => error)
    expect(err429).toBeInstanceOf(TelegramApiError)
    if (err429 instanceof TelegramApiError) {
      expect(err429.kind).toBe('rate_limit')
    }
    expect(rig.fake.recordedCalls.slice(before429).map((c) => c.method)).toEqual([
      'sendRichMessage'
    ])

    const before401 = rig.fake.recordedCalls.length
    rig.fake.injectNextError(TOKEN, 'sendRichMessage', {
      status: 401,
      errorCode: 400,
      description: 'Unauthorized'
    })
    const err401 = await deliverTelegramAnswer({
      client: rig.client,
      stateStore: rig.stateStore,
      externalId: 'ext:dm:401-mismatch',
      target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
      markdown: TABLE_MD,
      botName: 'Scout'
    }).catch((error: unknown) => error)
    expect(err401).toBeInstanceOf(TelegramApiError)
    expect(rig.fake.recordedCalls.slice(before401).map((c) => c.method)).toEqual([
      'sendRichMessage'
    ])
  })

  it('preserves overflow table cells in HTML fallback for short replies and refused documents', async () => {
    const rig = await createRig()
    cleanups.push(rig.cleanup)
    const overflowTable = [
      '| A | B |',
      '| --- | --- |',
      '| one | two | EXTRA_CELL_MUST_SURVIVE |'
    ].join('\n')

    const shortSent = await deliverTelegramAnswer({
      client: rig.client,
      stateStore: rig.stateStore,
      externalId: 'ext:dm:short-overflow',
      target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
      markdown: overflowTable,
      botName: 'Scout'
    })
    expect(shortSent).toHaveLength(1)
    expect(rig.fake.recordedCalls.map((c) => c.method)).toEqual(['sendMessage'])
    expect(String(rig.fake.recordedCalls[0]!.body.text)).toContain('EXTRA_CELL_MUST_SURVIVE')

    const beforeLong = rig.fake.recordedCalls.length
    rig.fake.injectNextError(TOKEN, 'sendDocument', {
      status: 403,
      errorCode: 403,
      description: 'Forbidden: not enough rights to send documents'
    })
    const longOverflow = `${overflowTable}\n\n${'detail line\n'.repeat(1200)}`
    const longSent = await deliverTelegramAnswer({
      client: rig.client,
      stateStore: rig.stateStore,
      externalId: 'ext:dm:long-overflow',
      target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
      markdown: longOverflow,
      botName: 'Scout'
    })
    expect(longSent.length).toBeGreaterThan(0)
    const longCalls = rig.fake.recordedCalls.slice(beforeLong)
    expect(longCalls[0]!.method).toBe('sendDocument')
    const htmlBodies = longCalls
      .filter((c) => c.method === 'sendMessage')
      .map((c) => String(c.body.text))
      .join('\n')
    expect(htmlBodies).toContain('EXTRA_CELL_MUST_SURVIVE')
  })

  it('skips sendRichMessage when resuming a partially delivered chunked reply (fromChunk > 0)', async () => {
    const rig = await createRig()
    cleanups.push(rig.cleanup)
    const md = `${TABLE_MD}\n\n${'word '.repeat(900)}`
    const expectedChunks = chunkTelegramHtml(markdownToTelegramHtml(md), TELEGRAM_MAX_MESSAGE_CHARS)
    expect(expectedChunks.length).toBeGreaterThan(1)
    const fromChunk = 1
    let chunksReported = 0

    const sent = await deliverTelegramAnswer({
      client: rig.client,
      stateStore: rig.stateStore,
      externalId: 'ext:dm:resume',
      target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
      markdown: md,
      botName: 'Scout',
      fromChunk,
      onChunkSent: () => {
        chunksReported += 1
      }
    })
    expect(sent.length).toBe(expectedChunks.length - fromChunk)
    expect(chunksReported).toBe(sent.length)
    expect(rig.fake.recordedCalls.every((c) => c.method === 'sendMessage')).toBe(true)
    expect(rig.fake.recordedCalls.map((c) => String(c.body.text))).toEqual(
      expectedChunks.slice(fromChunk)
    )
  })

  it('preserves original Markdown when an empty-data-row table produces no HTML chunks', async () => {
    const rig = await createRig()
    cleanups.push(rig.cleanup)
    rig.fake.injectNextError(TOKEN, 'sendRichMessage', {
      status: 400,
      errorCode: 400,
      description: 'Bad Request: RICH_MESSAGE_INVALID'
    })
    const markdown = '| A | B |\n| --- | --- |\n| | |'
    const sent = await deliverTelegramAnswer({
      client: rig.client,
      stateStore: rig.stateStore,
      externalId: 'ext:dm:empty-row-fallback',
      target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
      markdown,
      botName: 'Scout'
    })
    expect(sent).toHaveLength(1)
    expect(rig.fake.recordedCalls.map((c) => c.method)).toEqual(['sendRichMessage', 'sendMessage'])
    const html = String(rig.fake.recordedCalls[1]!.body.text)
    expect(html).toContain('| A | B |')
    expect(html).toContain('| --- | --- |')
    expect(html).toContain('| | |')
  })

  it('records an accepted Rich Message even when its HTML fallback has no chunks and never reposts', async () => {
    const rig = await createRig()
    cleanups.push(rig.cleanup)
    const markdown = '| A | B |\n| --- | --- |\n| | |'
    let acceptedChunks = 0
    vi.spyOn(rig.stateStore, 'addMessageToThread').mockRejectedValueOnce(
      new Error('state read failed')
    )
    await expect(
      deliverTelegramAnswer({
        client: rig.client,
        stateStore: rig.stateStore,
        externalId: 'ext:dm:empty-row-state-failure',
        target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
        markdown,
        botName: 'Scout',
        onChunkSent: () => {
          acceptedChunks += 1
        }
      })
    ).rejects.toThrow('state read failed')
    expect(rig.fake.recordedCalls.map((c) => c.method)).toEqual(['sendRichMessage'])
    expect(acceptedChunks).toBe(1)

    const retried = await deliverTelegramAnswer({
      client: rig.client,
      stateStore: rig.stateStore,
      externalId: 'ext:dm:empty-row-state-failure',
      target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
      markdown,
      botName: 'Scout',
      fromChunk: acceptedChunks
    })
    expect(retried).toEqual([])
    expect(rig.fake.recordedCalls.map((c) => c.method)).toEqual(['sendRichMessage'])
  })
})
