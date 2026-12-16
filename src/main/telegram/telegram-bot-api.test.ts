import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { inspect } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { TelegramApiError } from './telegram-api-types'
import {
  buildTelegramReplyParameters,
  TELEGRAM_MAX_INBOUND_FILE_BYTES,
  TELEGRAM_MAX_OUTBOUND_DOCUMENT_BYTES,
  TELEGRAM_MAX_OUTBOUND_PHOTO_BYTES,
  TelegramBotApiClient
} from './telegram-bot-api'

const FAKE_TOKEN = ['100001001', `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')

async function startMockServer(
  handler: (req: IncomingMessage, body: Buffer, res: ServerResponse) => void
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => handler(req, Buffer.concat(chunks), res))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('unexpected address')
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())))
  }
}

describe('TelegramBotApiClient', () => {
  const closers: (() => Promise<void>)[] = []

  afterEach(async () => {
    setMainHttpClient(null)
    while (closers.length > 0) {
      await closers.pop()!()
    }
  })

  it('calls getMe and classifies 429 retry_after, 409 conflict, and 401 unauthorized without leaking token', async () => {
    let mode: 'ok' | '429' | '409' | '401' = 'ok'
    let lastSettingsBody: unknown
    const server = await startMockServer((req, body, res) => {
      res.setHeader('content-type', 'application/json')
      if (mode === 'ok' && req.url?.endsWith('/setMySettings')) {
        lastSettingsBody = JSON.parse(body.toString('utf8'))
        res.end(JSON.stringify({ ok: true, result: true }))
        return
      }
      if (mode === 'ok') {
        res.end(
          JSON.stringify({
            ok: true,
            result: {
              id: 100001001,
              is_bot: true,
              first_name: 'Scout',
              username: 'scout_a8f29c_bot',
              can_read_all_group_messages: false,
              can_join_groups: true,
              has_topics_enabled: true,
              allows_users_to_create_topics: true,
              has_topic_sidebar: false
            }
          })
        )
        return
      }
      if (mode === '429') {
        res.statusCode = 429
        res.end(
          JSON.stringify({
            ok: false,
            error_code: 429,
            description: `Too Many Requests for ${req.url}`,
            parameters: { retry_after: 12 }
          })
        )
        return
      }
      if (mode === '409') {
        res.statusCode = 409
        res.end(
          JSON.stringify({
            ok: false,
            error_code: 409,
            description: 'Conflict: terminated by other getUpdates request'
          })
        )
        return
      }
      res.statusCode = 401
      res.end(JSON.stringify({ ok: false, error_code: 401, description: 'Unauthorized' }))
    })
    closers.push(server.close)
    const client = new TelegramBotApiClient({ token: FAKE_TOKEN, apiBaseUrl: server.baseUrl })

    const me = await client.getMe()
    expect(me.username).toBe('scout_a8f29c_bot')
    expect(me.can_read_all_group_messages).toBe(false)
    expect(me.has_topics_enabled).toBe(true)
    expect(me.allows_users_to_create_topics).toBe(true)
    expect(me.has_topic_sidebar).toBe(false)

    expect(await client.setMySettings({ canReadAllGroupMessages: true })).toBe(true)
    expect(lastSettingsBody).toEqual({ can_read_all_group_messages: true })

    expect(await client.setMySettings({ hasTopicsEnabled: true, hasTopicSidebar: true })).toBe(true)
    expect(lastSettingsBody).toEqual({ has_topics_enabled: true, has_topic_sidebar: true })

    expect(
      await client.setMySettings({ hasTopicsEnabled: false, allowsUsersToCreateTopics: false })
    ).toBe(true)
    expect(lastSettingsBody).toEqual({
      has_topics_enabled: false,
      allows_users_to_create_topics: false
    })

    expect(await client.setMySettings({ hasTopicSidebar: false })).toBe(true)
    expect(lastSettingsBody).toEqual({ has_topic_sidebar: false })

    mode = '429'
    const err429 = await client.getMe().catch((e: unknown) => e)
    expect(err429).toBeInstanceOf(TelegramApiError)
    if (err429 instanceof TelegramApiError) {
      expect(err429.kind).toBe('rate_limit')
      expect(err429.retryAfterSec).toBe(12)
      expect(err429.message).not.toContain(FAKE_TOKEN)
    }

    mode = '409'
    const err409 = await client.getUpdates({ offset: 1, timeout: 1 }).catch((e: unknown) => e)
    expect(err409).toBeInstanceOf(TelegramApiError)
    if (err409 instanceof TelegramApiError) {
      expect(err409.kind).toBe('conflict')
    }

    mode = '401'
    const err401 = await client.getMe().catch((e: unknown) => e)
    expect(err401).toBeInstanceOf(TelegramApiError)
    if (err401 instanceof TelegramApiError) {
      expect(err401.kind).toBe('unauthorized')
    }
  })

  it('retries sendMessageWithHtmlFallback as plain text on 400 entity parse error', async () => {
    const seenBodies: Record<string, unknown>[] = []
    const server = await startMockServer((_req, body, res) => {
      const parsed: unknown = JSON.parse(body.toString('utf8'))
      const record =
        typeof parsed === 'object' && parsed !== null
          ? Object.fromEntries(Object.entries(parsed))
          : {}
      seenBodies.push(record)
      res.setHeader('content-type', 'application/json')
      if (record.parse_mode === 'HTML') {
        res.statusCode = 400
        res.end(
          JSON.stringify({
            ok: false,
            error_code: 400,
            description: "Bad Request: can't parse entities: Can't find end tag"
          })
        )
        return
      }
      res.end(
        JSON.stringify({
          ok: true,
          result: { message_id: 42, chat: { id: 99, type: 'private' }, date: 1700000000 }
        })
      )
    })
    closers.push(server.close)
    const client = new TelegramBotApiClient({ token: FAKE_TOKEN, apiBaseUrl: server.baseUrl })

    const msg = await client.sendMessageWithHtmlFallback({
      chatId: 99,
      html: '<b>unclosed',
      plainFallback: 'plain fallback'
    })
    expect(msg.message_id).toBe(42)
    expect(seenBodies).toHaveLength(2)
    expect(seenBodies[0]?.parse_mode).toBe('HTML')
    expect(seenBodies[1]?.parse_mode).toBeUndefined()
    expect(seenBodies[1]?.text).toBe('plain fallback')
  })

  it('enforces 10 MB photo, 50 MB document, and 20 MB download size boundaries and rejects traversal', async () => {
    const server = await startMockServer((req, _body, res) => {
      if (req.url?.includes('/file/')) {
        res.setHeader('content-length', String(TELEGRAM_MAX_INBOUND_FILE_BYTES + 1))
        res.end(Buffer.from('tiny'))
        return
      }
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          ok: true,
          result: { message_id: 7, chat: { id: 1, type: 'private' }, date: 1700000000 }
        })
      )
    })
    closers.push(server.close)
    const client = new TelegramBotApiClient({ token: FAKE_TOKEN, apiBaseUrl: server.baseUrl })

    const oversizedPhoto = new Uint8Array(TELEGRAM_MAX_OUTBOUND_PHOTO_BYTES + 1)
    await expect(
      client.sendPhoto({ chatId: 1, photo: oversizedPhoto, filename: 'big.png' })
    ).rejects.toMatchObject({ kind: 'file_too_large' })

    const oversizedDoc = new Uint8Array(TELEGRAM_MAX_OUTBOUND_DOCUMENT_BYTES + 1)
    await expect(
      client.sendDocument({ chatId: 1, document: oversizedDoc, filename: 'big.bin' })
    ).rejects.toMatchObject({ kind: 'file_too_large' })

    await expect(client.downloadFile('documents/huge.bin')).rejects.toMatchObject({
      kind: 'file_too_large'
    })
    await expect(client.downloadFile('../secret')).rejects.toBeInstanceOf(TelegramApiError)
    await expect(client.downloadFile('documents/%2E%2e/%2e%2e/secret')).rejects.toMatchObject({
      description: 'Invalid Telegram file path.'
    })

    const okDoc = await client.sendDocument({
      chatId: 1,
      document: Buffer.from('# report'),
      filename: 'reply.md',
      mimeType: 'text/markdown'
    })
    expect(okDoc.message_id).toBe(7)
  })

  it('never leaks the token through error inspection, aborts chunked >20 MB downloads, and times out stalled calls', async () => {
    const malformedClient = new TelegramBotApiClient({
      token: FAKE_TOKEN,
      apiBaseUrl: 'http://[::1]:invalid-port'
    })
    const malformedErr = await malformedClient.getMe().catch((e: unknown) => e)
    expect(malformedErr).toBeInstanceOf(TelegramApiError)
    expect(inspect(malformedErr)).not.toContain(FAKE_TOKEN)

    let chunksPulled = 0
    const streamClient = new TelegramBotApiClient({
      token: FAKE_TOKEN,
      fetchFn: async () => {
        const mb = new Uint8Array(1024 * 1024)
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            chunksPulled += 1
            if (chunksPulled > 50) {
              controller.close()
              return
            }
            controller.enqueue(mb)
          }
        })
        return new Response(body, { status: 200 })
      }
    })
    await expect(streamClient.downloadFile('documents/streamed.bin')).rejects.toMatchObject({
      kind: 'file_too_large'
    })
    expect(chunksPulled).toBeLessThanOrEqual(22)

    // A body that fails after the headers arrived is a network failure, not an API error.
    const brokenBody = new TelegramBotApiClient({
      token: FAKE_TOKEN,
      fetchFn: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              controller.error(new Error('socket hang up'))
            }
          }),
          { status: 200 }
        )
    })
    await expect(brokenBody.getMe()).rejects.toMatchObject({ kind: 'network' })

    // Never answers, so only the per-request timeout can end getMe.
    const server = await startMockServer(() => undefined)
    closers.push(server.close)

    const client = new TelegramBotApiClient({
      token: FAKE_TOKEN,
      apiBaseUrl: server.baseUrl,
      requestTimeoutMs: 120
    })

    const timeoutErr = await client.getMe().catch((e: unknown) => e)
    expect(timeoutErr).toBeInstanceOf(TelegramApiError)
    if (timeoutErr instanceof TelegramApiError) {
      expect(timeoutErr.kind).toBe('network')
      expect(inspect(timeoutErr)).not.toContain(FAKE_TOKEN)
    }
  })

  it('omits reply_parameters in private chats and keeps them in groups across JSON and multipart sends', async () => {
    expect(buildTelegramReplyParameters({ chatId: 500001, replyToMessageId: 42 })).toBeUndefined()
    expect(buildTelegramReplyParameters({ chatId: '500001', replyToMessageId: 42 })).toBeUndefined()
    expect(
      buildTelegramReplyParameters({ chatId: -100500, chatType: 'private', replyToMessageId: 42 })
    ).toBeUndefined()
    expect(buildTelegramReplyParameters({ chatId: -100500 })).toBeUndefined()
    expect(buildTelegramReplyParameters({ chatId: -500, replyToMessageId: 42 })).toEqual({
      message_id: 42,
      allow_sending_without_reply: true
    })
    expect(
      buildTelegramReplyParameters({
        chatId: -100500,
        chatType: 'supergroup',
        replyToMessageId: 42
      })
    ).toEqual({ message_id: 42, allow_sending_without_reply: true })
    expect(buildTelegramReplyParameters({ chatId: '-100500', replyToMessageId: 42 })).toEqual({
      message_id: 42,
      allow_sending_without_reply: true
    })
    expect(buildTelegramReplyParameters({ chatId: '@ops_channel', replyToMessageId: 42 })).toEqual({
      message_id: 42,
      allow_sending_without_reply: true
    })

    const recorded: { method: string; raw: string }[] = []
    const server = await startMockServer((req, body, res) => {
      const method = req.url?.split('/').pop() ?? ''
      const raw = body.toString('utf8')
      recorded.push({ method, raw })
      res.setHeader('content-type', 'application/json')
      if (method === 'sendMessage' && raw.includes('"parse_mode":"HTML"')) {
        res.statusCode = 400
        res.end(
          JSON.stringify({
            ok: false,
            error_code: 400,
            description: "Bad Request: can't parse entities"
          })
        )
        return
      }
      res.end(
        JSON.stringify({
          ok: true,
          result: { message_id: 99, chat: { id: 1, type: 'private' }, date: 1700000000 }
        })
      )
    })
    closers.push(server.close)
    const client = new TelegramBotApiClient({ token: FAKE_TOKEN, apiBaseUrl: server.baseUrl })

    for (const chatId of [500001, -100500]) {
      await client.sendMessage({ chatId, text: 'hello', replyToMessageId: 77 })
      await client.sendMessageWithHtmlFallback({
        chatId,
        html: '<b>broken',
        plainFallback: 'broken',
        replyToMessageId: 77
      })
      await client.sendPhoto({
        chatId,
        photo: Buffer.from('img'),
        filename: 'shot.png',
        replyToMessageId: 77
      })
      await client.sendDocument({
        chatId,
        document: Buffer.from('# doc'),
        filename: 'reply.md',
        replyToMessageId: 77
      })
    }

    const dmCalls = recorded.slice(0, 5)
    const groupCalls = recorded.slice(5)
    expect(dmCalls.map((c) => c.method)).toEqual([
      'sendMessage',
      'sendMessage',
      'sendMessage',
      'sendPhoto',
      'sendDocument'
    ])
    expect(dmCalls.every((c) => !c.raw.includes('reply_parameters'))).toBe(true)
    expect(groupCalls).toHaveLength(5)
    expect(
      groupCalls.every(
        (c) =>
          c.raw.includes('reply_parameters') &&
          c.raw.includes('"message_id":77') &&
          c.raw.includes('"allow_sending_without_reply":true')
      )
    ).toBe(true)
  })

  it('routes default Bot API calls through the proxy-aware main HTTP client', async () => {
    const urls: string[] = []
    setMainHttpClient({
      proxySession: () => null,
      fetch: async (url) => {
        urls.push(url)
        return new Response(
          JSON.stringify({
            ok: true,
            result: {
              id: 100001001,
              is_bot: true,
              first_name: 'Scout',
              username: 'scout_proxy_bot'
            }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
    })

    const client = new TelegramBotApiClient({
      token: FAKE_TOKEN,
      apiBaseUrl: 'https://api.telegram.org'
    })

    expect(await client.getMe()).toMatchObject({ username: 'scout_proxy_bot' })
    expect(urls).toEqual([`https://api.telegram.org/bot${FAKE_TOKEN}/getMe`])
  })
})
