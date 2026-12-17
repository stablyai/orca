import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramApiError } from './telegram-api-types'
import { TelegramBotApiClient } from './telegram-bot-api'
import {
  DEFAULT_TELEGRAM_DRAFT_KEEPALIVE_MS,
  DEFAULT_TELEGRAM_DRAFT_THROTTLE_MS,
  extractLiveAssistantProse,
  formatTelegramDraftPreview,
  sliceTailAtCodeUnitLimit,
  TelegramDraftBackoff,
  TelegramDraftStream
} from './telegram-draft-stream'
import { stripTelegramHtml, TELEGRAM_MAX_MESSAGE_CHARS } from './telegram-format'

const BOT_ID = '100001001'
const FAKE_TOKEN = [BOT_ID, `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const FIXED_NOW_MS = 1_700_000_100_000

function makeAssistantLiveItem(itemId: string, text: string): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence: 1,
    observedAt: FIXED_NOW_MS,
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text }]
    }
  }
}

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return true
      }
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

function hasBalancedTags(html: string): boolean {
  const stack: string[] = []
  const re = /<(\/?)([a-z]+)(?:\s[^>]*)?>/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(html)) !== null) {
    const closing = match[1] === '/'
    const name = match[2]!.toLowerCase()
    if (!closing) {
      stack.push(name)
    } else if (stack.pop() !== name) {
      return false
    }
  }
  return stack.length === 0
}

describe('Telegram draft preview formatting', () => {
  it('bounds long streaming output smoothly to <= 4096 code units without breaking surrogates or HTML tags', () => {
    const emojiHead = `${'😀'.repeat(2100)} trailing **bold** & <tag> output`
    const emojiPreview = formatTelegramDraftPreview(emojiHead)
    expect(emojiPreview.html.startsWith('…\n')).toBe(true)
    expect(emojiPreview.html.length).toBeLessThanOrEqual(TELEGRAM_MAX_MESSAGE_CHARS)
    expect(stripTelegramHtml(emojiPreview.html).length).toBeLessThanOrEqual(
      TELEGRAM_MAX_MESSAGE_CHARS
    )
    expect(emojiPreview.plain.length).toBeLessThanOrEqual(TELEGRAM_MAX_MESSAGE_CHARS)
    expect(emojiPreview.html.length).toBeGreaterThan(3900)
    expect(emojiPreview.html).toContain('<b>bold</b>')
    expect(emojiPreview.html).toContain('&amp; &lt;tag&gt; output')
    expect(hasLoneSurrogate(emojiPreview.html)).toBe(false)
    expect(hasLoneSurrogate(emojiPreview.plain)).toBe(false)
    expect(hasBalancedTags(emojiPreview.html)).toBe(true)

    // Heavy HTML escaping (< -> &lt;) must still stay strictly within 4,096 code units.
    const heavyEscape = '<'.repeat(5000)
    const escapedPreview = formatTelegramDraftPreview(heavyEscape)
    expect(escapedPreview.html.length).toBeLessThanOrEqual(TELEGRAM_MAX_MESSAGE_CHARS)
    expect(escapedPreview.plain.length).toBeLessThanOrEqual(TELEGRAM_MAX_MESSAGE_CHARS)
    expect(escapedPreview.html.endsWith('&lt;')).toBe(true)
    expect(hasBalancedTags(escapedPreview.html)).toBe(true)

    // Crossing 4,096 chars by a small delta keeps a full tail window rather than collapsing.
    const justOver = `${'a'.repeat(4090)} final-word`
    const justOverPreview = formatTelegramDraftPreview(justOver)
    expect(justOverPreview.html.length).toBeLessThanOrEqual(TELEGRAM_MAX_MESSAGE_CHARS)
    expect(justOverPreview.html.length).toBeGreaterThan(4000)
    expect(justOverPreview.html.endsWith('final-word')).toBe(true)

    // Surrogate pair boundary check for sliceTailAtCodeUnitLimit directly.
    expect(sliceTailAtCodeUnitLimit('a😀b', 2)).toBe('b')
    expect(sliceTailAtCodeUnitLimit('a😀b', 3)).toBe('😀b')
    expect(hasLoneSurrogate(sliceTailAtCodeUnitLimit('😀'.repeat(5), 3))).toBe(false)
  })

  it('withholds growing NO_REPLY markers when extracting live assistant prose', () => {
    expect(extractLiveAssistantProse([makeAssistantLiveItem('i1', 'NO_REP')])).toBeNull()
    expect(extractLiveAssistantProse([makeAssistantLiveItem('i1', 'NO_REPLY')])).toBeNull()
    expect(extractLiveAssistantProse([makeAssistantLiveItem('i1', 'Working answer')])).toEqual({
      itemId: 'i1',
      text: 'Working answer'
    })
  })
})

describe('TelegramDraftStream and Bot API sendMessageDraft', () => {
  const servers: FakeTelegramServer[] = []

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    while (servers.length > 0) {
      await servers.pop()!.close()
    }
  })

  it('keeps default draft + typing cadence under Telegram peer rate limits', () => {
    // 40 calls / 30s peer budget shared with sendChatAction every 4.5s (~7 calls / 30s).
    const maxDraftsIn30s = Math.floor(30_000 / DEFAULT_TELEGRAM_DRAFT_THROTTLE_MS)
    const maxTypingIn30s = Math.ceil(30_000 / 4_500)
    expect(maxDraftsIn30s + maxTypingIn30s).toBeLessThan(40)
    expect(DEFAULT_TELEGRAM_DRAFT_KEEPALIVE_MS).toBeGreaterThan(0)
    expect(DEFAULT_TELEGRAM_DRAFT_KEEPALIVE_MS).toBeLessThan(30_000)
  })

  it('validates draft_id, sends wire fields, and falls back to plain text on entity_parse', async () => {
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const baseUrl = await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: Number(BOT_ID),
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c10fe_bot'
    })
    const client = new TelegramBotApiClient({ token: FAKE_TOKEN, apiBaseUrl: baseUrl })

    await expect(
      client.sendMessageDraft({ chatId: 500001, draftId: 0, text: 'bad' })
    ).rejects.toThrow(/non-zero integer/)
    expect(fake.recordedCalls).toHaveLength(0)

    expect(
      await client.sendMessageDraft({
        chatId: 500001,
        draftId: 7,
        messageThreadId: 42,
        text: 'Hello',
        parseMode: 'HTML',
        canStop: true,
        keepOnStop: false
      })
    ).toBe(true)
    expect(fake.recordedCalls[0]).toMatchObject({
      method: 'sendMessageDraft',
      body: {
        chat_id: 500001,
        draft_id: 7,
        message_thread_id: 42,
        text: 'Hello',
        parse_mode: 'HTML',
        can_stop: true,
        keep_on_stop: false
      }
    })

    fake.injectNextError(FAKE_TOKEN, 'sendMessageDraft', {
      status: 400,
      errorCode: 400,
      description: "Bad Request: can't parse entities: Unclosed tag"
    })
    expect(
      await client.sendMessageDraftWithHtmlFallback({
        chatId: 500001,
        draftId: 7,
        html: '<b>broken',
        plainFallback: 'broken',
        canStop: true
      })
    ).toBe(true)
    const draftCalls = fake.recordedCalls.filter((c) => c.method === 'sendMessageDraft')
    expect(draftCalls).toHaveLength(3)
    expect(draftCalls[1]!.body).toMatchObject({ text: '<b>broken', parse_mode: 'HTML' })
    expect(draftCalls[2]!.body).toMatchObject({ text: 'broken', draft_id: 7, can_stop: true })
    expect(draftCalls[2]!.body.parse_mode).toBeUndefined()
  })

  it('prevents overlapping out-of-order draft calls, throttles bursts, and cleans up timers on stop()', async () => {
    vi.useFakeTimers()
    let now = 0
    let inFlight = 0
    let maxInFlight = 0
    const sentPayloads: unknown[] = []
    const resolvers: (() => void)[] = []
    const abortedSignals: boolean[] = []

    const client = new TelegramBotApiClient({
      token: FAKE_TOKEN,
      apiBaseUrl: 'http://telegram.invalid',
      fetchFn: (_input, init) => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        sentPayloads.push(JSON.parse(String(init?.body ?? '{}')))
        const signal = init?.signal
        return new Promise<Response>((resolve, reject) => {
          const onAbort = () => {
            inFlight -= 1
            abortedSignals.push(true)
            reject(new DOMException('Aborted', 'AbortError'))
          }
          if (signal?.aborted) {
            onAbort()
            return
          }
          signal?.addEventListener('abort', onAbort, { once: true })
          resolvers.push(() => {
            signal?.removeEventListener('abort', onAbort)
            inFlight -= 1
            resolve(
              new Response(JSON.stringify({ ok: true, result: true }), {
                status: 200,
                headers: { 'content-type': 'application/json' }
              })
            )
          })
        })
      }
    })

    const stream = new TelegramDraftStream({
      client,
      chatId: 500001,
      draftId: 12,
      messageThreadId: 99,
      canStop: true,
      now: () => now
    })

    // First update fires immediately, even at epoch 0.
    stream.update('Step 1')
    expect(sentPayloads).toHaveLength(1)
    expect(sentPayloads[0]).toMatchObject({
      chat_id: 500001,
      draft_id: 12,
      message_thread_id: 99,
      text: 'Step 1',
      parse_mode: 'HTML',
      can_stop: true
    })

    // Rapid updates while in-flight coalesce without overlapping requests.
    stream.update('Step 2')
    stream.update('Step 3')
    expect(sentPayloads).toHaveLength(1)
    expect(maxInFlight).toBe(1)

    // Complete first request at t=100; coalesced update waits for default throttle window.
    now = 100
    resolvers.shift()!()
    await Promise.resolve()
    await Promise.resolve()
    expect(sentPayloads).toHaveLength(1)

    now = 100 + DEFAULT_TELEGRAM_DRAFT_THROTTLE_MS
    await vi.advanceTimersByTimeAsync(DEFAULT_TELEGRAM_DRAFT_THROTTLE_MS)
    expect(sentPayloads).toHaveLength(2)
    expect(sentPayloads[1]).toMatchObject({ draft_id: 12, text: 'Step 3' })
    expect(maxInFlight).toBe(1)

    // Stopping while second request is in-flight aborts cleanly and blocks later updates.
    stream.update('Step 4 should never send')
    await stream.stop()
    expect(abortedSignals).toEqual([true])
    expect(vi.getTimerCount()).toBe(0)

    stream.update('Step 5 after stop')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sentPayloads).toHaveLength(2)
  })

  it('refreshes an unchanged draft before Telegram 30s expiry and stops cleanly on stop() or error', async () => {
    vi.useFakeTimers()
    let now = 0
    const sentPayloads: unknown[] = []
    let failNext = false
    const onError = vi.fn()

    const client = new TelegramBotApiClient({
      token: FAKE_TOKEN,
      apiBaseUrl: 'http://telegram.invalid',
      fetchFn: (_input, init) => {
        sentPayloads.push(JSON.parse(String(init?.body ?? '{}')))
        if (failNext) {
          failNext = false
          return Promise.resolve(
            new Response(
              JSON.stringify({
                ok: false,
                error_code: 429,
                description: 'Too Many Requests',
                parameters: { retry_after: 10 }
              }),
              { status: 429, headers: { 'content-type': 'application/json' } }
            )
          )
        }
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, result: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
        )
      }
    })

    const stream = new TelegramDraftStream({
      client,
      chatId: 500001,
      draftId: 5,
      canStop: true,
      now: () => now,
      onError
    })

    stream.update('Running tests')
    await vi.advanceTimersByTimeAsync(0)
    expect(sentPayloads).toHaveLength(1)

    // Identical text update does not bypass dedup early.
    stream.update('Running tests')
    expect(sentPayloads).toHaveLength(1)

    // Just before keepAliveMs: still 1 call.
    now += DEFAULT_TELEGRAM_DRAFT_KEEPALIVE_MS - 1
    await vi.advanceTimersByTimeAsync(DEFAULT_TELEGRAM_DRAFT_KEEPALIVE_MS - 1)
    expect(sentPayloads).toHaveLength(1)

    // At keepAliveMs (< 30s): keep-alive re-sends identical text with the same draft_id.
    now += 1
    await vi.advanceTimersByTimeAsync(1)
    expect(sentPayloads).toHaveLength(2)
    expect(sentPayloads[1]).toMatchObject({
      draft_id: 5,
      text: 'Running tests',
      can_stop: true
    })

    // Second keep-alive repeats on sustained silence.
    now += DEFAULT_TELEGRAM_DRAFT_KEEPALIVE_MS
    await vi.advanceTimersByTimeAsync(DEFAULT_TELEGRAM_DRAFT_KEEPALIVE_MS)
    expect(sentPayloads).toHaveLength(3)

    // Stopping cancels the keep-alive timer cleanly.
    await stream.stop()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sentPayloads).toHaveLength(3)

    // A failure during keep-alive disables the stream, reports error, and leaves no timer.
    const failingStream = new TelegramDraftStream({
      client,
      chatId: 500001,
      draftId: 6,
      canStop: true,
      now: () => now,
      onError
    })
    failingStream.update('Long build')
    await vi.advanceTimersByTimeAsync(0)
    expect(sentPayloads).toHaveLength(4)

    failNext = true
    now += DEFAULT_TELEGRAM_DRAFT_KEEPALIVE_MS
    await vi.advanceTimersByTimeAsync(DEFAULT_TELEGRAM_DRAFT_KEEPALIVE_MS)
    expect(sentPayloads).toHaveLength(5)
    expect(failingStream.isDisabled).toBe(true)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(sentPayloads).toHaveLength(5)
  })

  it('rearms keepalive when A -> B -> A resolves to duplicate text, handles result:false as failure, and honors shared backoff', async () => {
    vi.useFakeTimers()
    let now = 0
    const sentPayloads: unknown[] = []
    let nextResult = true
    let backedOff = false
    const onError = vi.fn()
    const onDisabled = vi.fn()

    const client = new TelegramBotApiClient({
      token: FAKE_TOKEN,
      apiBaseUrl: 'http://telegram.invalid',
      fetchFn: (_input, init) => {
        sentPayloads.push(JSON.parse(String(init?.body ?? '{}')))
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, result: nextResult }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
        )
      }
    })

    // 1. A -> B -> A within throttle window discards duplicate flush yet still refreshes at keepAliveMs from last send.
    const stream = new TelegramDraftStream({
      client,
      chatId: 500001,
      draftId: 15,
      canStop: true,
      now: () => now,
      isBackedOff: () => backedOff,
      onDisabled,
      onError
    })
    stream.update('A')
    await vi.advanceTimersByTimeAsync(0)
    expect(sentPayloads).toHaveLength(1)

    // Within throttle window after 'A' was sent, queue 'B' then revert to 'A' before flush fires.
    now = 100
    await vi.advanceTimersByTimeAsync(100)
    stream.update('B')
    now = 200
    await vi.advanceTimersByTimeAsync(100)
    stream.update('A')
    now = DEFAULT_TELEGRAM_DRAFT_THROTTLE_MS
    await vi.advanceTimersByTimeAsync(DEFAULT_TELEGRAM_DRAFT_THROTTLE_MS - 200)
    // Duplicate 'A' was discarded without resending early.
    expect(sentPayloads).toHaveLength(1)

    // Keepalive must still fire at t = DEFAULT_TELEGRAM_DRAFT_KEEPALIVE_MS (20s after t=0 send).
    const remaining = DEFAULT_TELEGRAM_DRAFT_KEEPALIVE_MS - now
    now += remaining
    await vi.advanceTimersByTimeAsync(remaining)
    expect(sentPayloads).toHaveLength(2)
    expect(sentPayloads[1]).toMatchObject({ draft_id: 15, text: 'A' })

    // 2. Shared bot-wide backoff prevents already-open stream's keepalive from firing.
    backedOff = true
    now += DEFAULT_TELEGRAM_DRAFT_KEEPALIVE_MS
    await vi.advanceTimersByTimeAsync(DEFAULT_TELEGRAM_DRAFT_KEEPALIVE_MS)
    expect(sentPayloads).toHaveLength(2)
    expect(stream.isDisabled).toBe(true)
    expect(onDisabled).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)

    // 3. result: false must NOT mark hasSent or arm keepalive; routes through error fallback.
    backedOff = false
    nextResult = false
    const falseStream = new TelegramDraftStream({
      client,
      chatId: 500001,
      draftId: 16,
      canStop: true,
      now: () => now,
      onError
    })
    falseStream.update('Draft that returns false')
    await vi.advanceTimersByTimeAsync(0)
    expect(falseStream.hasSent).toBe(false)
    expect(falseStream.isDisabled).toBe(true)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('tracks bot-level and chat-level backoff without shrinking longer active cooldowns', () => {
    const backoff = new TelegramDraftBackoff()
    backoff.recordFailure(
      BOT_ID,
      500001,
      new TelegramApiError({
        method: 'sendMessageDraft',
        httpStatus: 429,
        description: 'Too Many Requests',
        retryAfterSec: 30
      }),
      1_000
    )
    expect(backoff.isBackedOff(BOT_ID, 500001, 20_000)).toBe(true)
    expect(backoff.isBackedOff(BOT_ID, 999999, 20_000)).toBe(true)

    // Shorter 429 does not shrink the remaining 30s window.
    backoff.recordFailure(
      BOT_ID,
      500001,
      new TelegramApiError({
        method: 'sendMessageDraft',
        httpStatus: 429,
        description: 'Too Many Requests',
        retryAfterSec: 5
      }),
      2_000
    )
    expect(backoff.isBackedOff(BOT_ID, 500001, 25_000)).toBe(true)
    expect(backoff.isBackedOff(BOT_ID, 500001, 31_000)).toBe(false)

    // 400 error backs off only that chat, not other chats on the same bot.
    backoff.recordFailure(
      BOT_ID,
      500001,
      new TelegramApiError({
        method: 'sendMessageDraft',
        httpStatus: 400,
        description: 'Bad Request: draft unsupported for chat'
      }),
      40_000
    )
    expect(backoff.isBackedOff(BOT_ID, 500001, 50_000)).toBe(true)
    expect(backoff.isBackedOff(BOT_ID, 500002, 50_000)).toBe(false)
  })
})
