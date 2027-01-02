import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import type { BotRef } from '@/lib/bot-hosts'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  NATIVE_CHAT_RECENT_MENTIONS_STORAGE_KEY,
  readNativeChatMentionRecency,
  recordNativeChatRecentChat,
  recordNativeChatRecentMention,
  resetNativeChatMentionRecencyForTest
} from './native-chat-recent-mentions'
import { formatNativeChatMentionRecencyReason } from './native-chat-mention-recency-reason'
import {
  recordBotChatSendOnAdmission,
  wrapBotItemPendingCommentSend
} from '../bots/chats/bot-chat-interaction-recency'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const NOW = 1_700_000_000_000

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key: string) {
      return store.get(key) ?? null
    },
    key(index: number) {
      return [...store.keys()][index] ?? null
    },
    removeItem(key: string) {
      store.delete(key)
    },
    setItem(key: string, value: string) {
      store.set(key, value)
    }
  }
}

const interpolate = (template: string, params?: Record<string, unknown>): string =>
  template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(params?.[key] ?? ''))

const testTranslate: Translate = (_key, fallback, options) => {
  const params =
    options && typeof options === 'object' ? Object.fromEntries(Object.entries(options)) : undefined
  return interpolate(fallback, params)
}

describe('native-chat recent mentions storage, formatting, and user-only recording', () => {
  let storage: Storage

  beforeEach(() => {
    storage = createMemoryStorage()
    vi.stubGlobal('localStorage', storage)
    resetNativeChatMentionRecencyForTest()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    resetNativeChatMentionRecencyForTest()
  })

  it('performs fresh read-modify-write so concurrent windows never clobber each other', () => {
    // Window A records Bot A.
    recordNativeChatRecentChat('local\0bot-a', NOW - 2 * MINUTE)

    // Window B writes Bot B directly to shared localStorage without firing a storage event in Window A.
    const raw = JSON.parse(storage.getItem(NATIVE_CHAT_RECENT_MENTIONS_STORAGE_KEY) ?? '{}')
    raw.entries['local\0bot-b'] = { mentionedAt: NOW - 1 * MINUTE }
    storage.setItem(NATIVE_CHAT_RECENT_MENTIONS_STORAGE_KEY, JSON.stringify(raw))

    // Window A records Bot C: must preserve Window B's Bot B entry alongside Bot A and Bot C.
    recordNativeChatRecentMention('local\0bot-c', NOW)

    const persisted = readNativeChatMentionRecency()
    expect(persisted['local\0bot-a']).toEqual({ chattedAt: NOW - 2 * MINUTE })
    expect(persisted['local\0bot-b']).toEqual({ mentionedAt: NOW - 1 * MINUTE })
    expect(persisted['local\0bot-c']).toEqual({ mentionedAt: NOW })
  })

  it('migrates legacy string-array localStorage payloads and survives corrupt or blocked storage', () => {
    storage.setItem(
      NATIVE_CHAT_RECENT_MENTIONS_STORAGE_KEY,
      JSON.stringify(['local\0old-a', 'local\0old-b'])
    )
    const legacy = readNativeChatMentionRecency()
    expect(legacy['local\0old-a']).toEqual({ legacyOrder: 0 })
    expect(legacy['local\0old-b']).toEqual({ legacyOrder: 1 })

    // Corrupt JSON does not throw.
    storage.setItem(NATIVE_CHAT_RECENT_MENTIONS_STORAGE_KEY, '{not-json')
    expect(readNativeChatMentionRecency()).toEqual({})

    // Throwing storage falls back to in-memory cache without throwing.
    vi.stubGlobal('localStorage', {
      getItem() {
        throw new Error('blocked')
      },
      setItem() {
        throw new Error('blocked')
      }
    })
    recordNativeChatRecentChat('local\0fallback', NOW)
    expect(readNativeChatMentionRecency()['local\0fallback']).toEqual({ chattedAt: NOW })
  })

  it('preserves unpersisted interactions when getItem succeeds but setItem throws, and clears on recovery', () => {
    let failWrites = true
    const backing = new Map<string, string>()
    const flakyStorage: Storage = {
      get length() {
        return backing.size
      },
      clear() {
        backing.clear()
      },
      getItem(key: string) {
        return backing.get(key) ?? null
      },
      key(index: number) {
        return [...backing.keys()][index] ?? null
      },
      removeItem(key: string) {
        backing.delete(key)
      },
      setItem(key: string, value: string) {
        if (failWrites) {
          throw new Error('QuotaExceededError')
        }
        backing.set(key, value)
      }
    }
    vi.stubGlobal('localStorage', flakyStorage)

    // Case 1: getItem returns null, setItem throws -> recorded interaction survives later reads.
    recordNativeChatRecentChat('bot:alpha', 1000)
    expect(readNativeChatMentionRecency()['bot:alpha']).toEqual({ chattedAt: 1000 })

    // Case 2: getItem returns stale persisted JSON, setItem throws -> persisted and unpersisted merge.
    resetNativeChatMentionRecencyForTest()
    backing.set(
      NATIVE_CHAT_RECENT_MENTIONS_STORAGE_KEY,
      JSON.stringify({ v: 2, entries: { 'bot:old': { chattedAt: 500 } } })
    )
    recordNativeChatRecentChat('bot:new', 2000)
    recordNativeChatRecentMention('bot:old', 1500)
    expect(readNativeChatMentionRecency()).toEqual({
      'bot:new': { chattedAt: 2000 },
      'bot:old': { chattedAt: 500, mentionedAt: 1500 }
    })

    // Case 3: once setItem succeeds again, merged state persists and external clear yields {}.
    failWrites = false
    recordNativeChatRecentChat('bot:recovered', 3000)
    expect(readNativeChatMentionRecency()).toEqual({
      'bot:recovered': { chattedAt: 3000 },
      'bot:new': { chattedAt: 2000 },
      'bot:old': { chattedAt: 500, mentionedAt: 1500 }
    })
    flakyStorage.clear()
    expect(readNativeChatMentionRecency()).toEqual({})
  })

  it('formats concise localized reasons and omits them when no real timestamp exists', () => {
    expect(formatNativeChatMentionRecencyReason(undefined, NOW, testTranslate)).toBeUndefined()
    expect(
      formatNativeChatMentionRecencyReason({ kind: 'mentioned', at: 0 }, NOW, testTranslate)
    ).toBeUndefined()
    expect(
      formatNativeChatMentionRecencyReason(
        { kind: 'chatted', at: NOW - 10_000 },
        NOW,
        testTranslate
      )
    ).toBe('chatted just now')
    // Slight future clock skew clamps cleanly to "just now".
    expect(
      formatNativeChatMentionRecencyReason(
        { kind: 'mentioned', at: NOW + 5_000 },
        NOW,
        testTranslate
      )
    ).toBe('mentioned just now')
    expect(
      formatNativeChatMentionRecencyReason(
        { kind: 'chatted', at: NOW - 2 * MINUTE },
        NOW,
        testTranslate
      )
    ).toBe('chatted 2m ago')
    expect(
      formatNativeChatMentionRecencyReason(
        { kind: 'mentioned', at: NOW - 5 * MINUTE },
        NOW,
        testTranslate
      )
    ).toBe('mentioned 5m ago')
    expect(
      formatNativeChatMentionRecencyReason(
        { kind: 'chatted', at: NOW - 3 * HOUR },
        NOW,
        testTranslate
      )
    ).toBe('chatted 3h ago')
    expect(
      formatNativeChatMentionRecencyReason(
        { kind: 'mentioned', at: NOW - 1 * HOUR },
        NOW,
        testTranslate
      )
    ).toBe('mentioned 1h ago')
    expect(
      formatNativeChatMentionRecencyReason(
        { kind: 'chatted', at: NOW - 2 * DAY },
        NOW,
        testTranslate
      )
    ).toBe('chatted 2d ago')
    expect(
      formatNativeChatMentionRecencyReason(
        { kind: 'mentioned', at: NOW - 4 * DAY },
        NOW,
        testTranslate
      )
    ).toBe('mentioned 4d ago')
  })

  it('records chatted recency only for accepted human bot-chat sends, ignoring refusals and system turns', async () => {
    const bot: BotRef = { id: 'bot-1', hostId: LOCAL_EXECUTION_HOST_ID }
    const resolveBot = (workspaceId: string | null): BotRef | null =>
      workspaceId === 'folder:bot-1' ? bot : null

    // System continuation (e.g. usage-limit auto-continue) must NOT bump recency.
    recordBotChatSendOnAdmission({
      worktreeId: 'folder:bot-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      sent: true,
      isSystemContinuation: true,
      resolveBot,
      now: () => NOW
    })
    expect(readNativeChatMentionRecency()).toEqual({})

    // Refused send (false or rejected promise) must NOT bump recency.
    recordBotChatSendOnAdmission({
      worktreeId: 'folder:bot-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      sent: false,
      resolveBot,
      now: () => NOW
    })
    recordBotChatSendOnAdmission({
      worktreeId: 'folder:bot-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      sent: Promise.resolve(false),
      resolveBot,
      now: () => NOW
    })
    recordBotChatSendOnAdmission({
      worktreeId: 'folder:bot-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      sent: Promise.reject(new Error('network')),
      resolveBot,
      now: () => NOW
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(readNativeChatMentionRecency()).toEqual({})

    // Non-bot workspace send must NOT bump recency.
    recordBotChatSendOnAdmission({
      worktreeId: 'worktree:repo-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      sent: true,
      resolveBot,
      now: () => NOW
    })
    expect(readNativeChatMentionRecency()).toEqual({})

    // Accepted direct user send (sync 'queued' or async true) DOES record chatted recency.
    recordBotChatSendOnAdmission({
      worktreeId: 'folder:bot-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      sent: 'queued',
      resolveBot,
      now: () => NOW
    })
    expect(readNativeChatMentionRecency()['local\0bot-1']).toEqual({ chattedAt: NOW })

    recordBotChatSendOnAdmission({
      worktreeId: 'folder:bot-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      sent: Promise.resolve(true),
      resolveBot,
      now: () => NOW + MINUTE
    })
    await Promise.resolve()
    expect(readNativeChatMentionRecency()['local\0bot-1']).toEqual({ chattedAt: NOW + MINUTE })
  })

  it('records chatted recency across comment box, quick reply, and hover-card sends at the shared boundary', () => {
    let activeBot: BotRef = { id: 'bot-a', hostId: LOCAL_EXECUTION_HOST_ID }
    let tick = NOW
    const dispatched: string[] = []
    const send = wrapBotItemPendingCommentSend(
      (text: string, refused = false) => {
        if (refused) {
          return false
        }
        dispatched.push(text)
        return true
      },
      () => activeBot,
      { now: () => tick }
    )

    // Refused send does not record recency.
    expect(send('over-limit answer', true)).toBe(false)
    expect(readNativeChatMentionRecency()).toEqual({})

    // Comment box send records recency.
    send('comment box reply')
    expect(readNativeChatMentionRecency()['local\0bot-a']).toEqual({ chattedAt: NOW })

    // Quick reply / question-step answer updates recency.
    tick = NOW + MINUTE
    send('quick reply choice')
    expect(readNativeChatMentionRecency()['local\0bot-a']).toEqual({ chattedAt: NOW + MINUTE })

    // Hover-card answer after item handover to bot-b records against the current target bot.
    activeBot = { id: 'bot-b', hostId: LOCAL_EXECUTION_HOST_ID }
    tick = NOW + 2 * MINUTE
    send('hover card answer')
    expect(readNativeChatMentionRecency()['local\0bot-b']).toEqual({ chattedAt: NOW + 2 * MINUTE })
    expect(dispatched).toEqual(['comment box reply', 'quick reply choice', 'hover card answer'])
  })
})
