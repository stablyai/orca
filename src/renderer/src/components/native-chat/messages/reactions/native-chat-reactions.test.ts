// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ReactionsStore from './native-chat-reactions-store'
import {
  getNativeChatMessageReactions,
  toggleNativeChatMessageReaction
} from './native-chat-reactions-store'

const STORAGE_KEY = 'orca.nativeChat.messageReactions.v1'

/** Starts a case from a known stored value so the module's in-memory copy is reloaded, then clears storage. */
function resetStore(): void {
  localStorage.clear()
  // A successful write drops any unsaved edit left by an earlier case.
  toggleNativeChatMessageReaction('reset', 'reset', '👍')
  toggleNativeChatMessageReaction('reset', 'reset', '👍')
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 2, reactions: {}, order: [] }))
  getNativeChatMessageReactions('reset', 'reset')
  localStorage.clear()
}

beforeEach(() => {
  resetStore()
})

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('native chat reactions store', () => {
  it('toggles, isolates scopes, and persists reactions', () => {
    toggleNativeChatMessageReaction('room-alpha', 'msg-1', '👍')
    toggleNativeChatMessageReaction('room-alpha', 'msg-1', '🔥')

    expect(getNativeChatMessageReactions('room-alpha', 'msg-1')).toEqual(['👍', '🔥'])
    expect(getNativeChatMessageReactions('room-beta', 'msg-1')).toEqual([])

    toggleNativeChatMessageReaction('room-alpha', 'msg-1', '👍')
    expect(getNativeChatMessageReactions('room-alpha', 'msg-1')).toEqual(['🔥'])

    toggleNativeChatMessageReaction('room-alpha', 'msg-1', '🔥')
    expect(getNativeChatMessageReactions('room-alpha', 'msg-1')).toEqual([])
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('normalizes variation selectors and recovers from malformed storage', () => {
    localStorage.setItem(STORAGE_KEY, '{not valid json')
    expect(getNativeChatMessageReactions('session-a', 'msg-1')).toEqual([])

    toggleNativeChatMessageReaction('session-a', 'msg-1', '❤️')
    expect(getNativeChatMessageReactions('session-a', 'msg-1')).toEqual(['❤️'])

    toggleNativeChatMessageReaction('session-a', 'msg-1', '❤')
    expect(getNativeChatMessageReactions('session-a', 'msg-1')).toEqual([])
  })

  it('handles Object.prototype keys safely without colliding', () => {
    toggleNativeChatMessageReaction('constructor', 'toString', '👀')
    expect(getNativeChatMessageReactions('constructor', 'toString')).toEqual(['👀'])

    toggleNativeChatMessageReaction('constructor', 'toString', '👀')
    expect(getNativeChatMessageReactions('constructor', 'toString')).toEqual([])
  })

  it('evicts the oldest reacted message across scopes when the cap is reached', () => {
    toggleNativeChatMessageReaction('room-a', 'a1', '👍')
    for (let i = 1; i <= 499; i++) {
      toggleNativeChatMessageReaction('room-b', `b${i}`, '👍')
    }
    toggleNativeChatMessageReaction('room-a', 'a2', '👍')
    expect(getNativeChatMessageReactions('room-a', 'a1')).toEqual([])

    toggleNativeChatMessageReaction('room-b', 'b500', '👍')
    expect(getNativeChatMessageReactions('room-a', 'a2')).toEqual(['👍'])
    expect(getNativeChatMessageReactions('room-b', 'b1')).toEqual([])
    expect(getNativeChatMessageReactions('room-b', 'b2')).toEqual(['👍'])
  })

  it('keeps the saved reactions and their eviction order together when a write fails', async () => {
    const reload = async (saved: string | null): Promise<typeof ReactionsStore> => {
      // A fresh window starts with no in-memory copy and reads whatever storage holds.
      if (saved === null) {
        localStorage.removeItem(STORAGE_KEY)
      } else {
        localStorage.setItem(STORAGE_KEY, saved)
      }
      vi.resetModules()
      return import('./native-chat-reactions-store')
    }
    for (let i = 1; i <= 499; i++) {
      toggleNativeChatMessageReaction('room-a', `m${i}`, '👍')
    }
    toggleNativeChatMessageReaction('room-b', 'b500', '👍')
    const saved = localStorage.getItem(STORAGE_KEY)

    // The next write fails, as when storage has no room left for it.
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    toggleNativeChatMessageReaction('room-a', 'a501', '👍')
    setItem.mockRestore()
    expect(localStorage.getItem(STORAGE_KEY)).toBe(saved)

    const fresh = await reload(saved)
    fresh.toggleNativeChatMessageReaction('room-b', 'b502', '👍')
    // b500 was saved after m1-m499, so the oldest message m1 goes, not b500.
    expect(fresh.getNativeChatMessageReactions('room-b', 'b500')).toEqual(['👍'])
    expect(fresh.getNativeChatMessageReactions('room-a', 'm1')).toEqual([])
    expect(fresh.getNativeChatMessageReactions('room-a', 'a501')).toEqual([])
  })

  it('reads reactions saved in the earlier two-key format with their order', () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ 'room-a': { a1: ['👍'] }, 'room-b': { b1: ['🔥'] } })
    )
    localStorage.setItem(
      'orca.nativeChat.messageReactions.order.v1',
      JSON.stringify(['room-b\u0000b1', 'room-a\u0000a1'])
    )
    getNativeChatMessageReactions('room-a', 'a1')
    expect(getNativeChatMessageReactions('room-a', 'a1')).toEqual(['👍'])
    expect(getNativeChatMessageReactions('room-b', 'b1')).toEqual(['🔥'])

    // room-b/b1 is older in the saved order, so it is the one evicted at the cap.
    for (let i = 1; i <= 499; i++) {
      toggleNativeChatMessageReaction('room-c', `c${i}`, '👀')
    }
    expect(getNativeChatMessageReactions('room-b', 'b1')).toEqual([])
    expect(getNativeChatMessageReactions('room-a', 'a1')).toEqual(['👍'])
  })

  it('retains in-memory reactions when localStorage.setItem throws', () => {
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })

    toggleNativeChatMessageReaction('session-a', 'msg-1', '👍')
    expect(getNativeChatMessageReactions('session-a', 'msg-1')).toEqual(['👍'])
    setItem.mockRestore()
  })

  it('keeps an unsaved reaction when another window saves afterwards', () => {
    const setItem = vi.spyOn(localStorage, 'setItem')
    setItem.mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    toggleNativeChatMessageReaction('session-a', 'msg-1', '👍')
    setItem.mockRestore()
    expect(getNativeChatMessageReactions('session-a', 'msg-1')).toEqual(['👍'])

    // Another window saves a reaction in a different conversation.
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 2,
        reactions: { 'session-b': { 'msg-9': ['🔥'] } },
        order: ['session-b\u0000msg-9']
      })
    )
    expect(getNativeChatMessageReactions('session-a', 'msg-1')).toEqual(['👍'])
    expect(getNativeChatMessageReactions('session-b', 'msg-9')).toEqual(['🔥'])
  })
  it("replays only this window's emoji edits over another window's save", () => {
    toggleNativeChatMessageReaction('session-a', 'msg-1', '👍')
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    toggleNativeChatMessageReaction('session-a', 'msg-1', '🔥')
    setItem.mockRestore()

    // Another window saves 👀 on the same message.
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 2,
        reactions: { 'session-a': { 'msg-1': ['👍', '👀'] } },
        order: ['session-a\u0000msg-1']
      })
    )
    expect(getNativeChatMessageReactions('session-a', 'msg-1')).toEqual(['👍', '👀', '🔥'])
  })

  it("keeps a message's eviction age when replaying an unsaved removal", () => {
    toggleNativeChatMessageReaction('room-a', 'm1', '👍')
    toggleNativeChatMessageReaction('room-a', 'm1', '🔥')
    for (let i = 2; i <= 500; i++) {
      toggleNativeChatMessageReaction('room-a', `m${i}`, '👍')
    }
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    toggleNativeChatMessageReaction('room-a', 'm1', '🔥')
    setItem.mockRestore()

    // Another window updates the newest message, m500.
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as {
      reactions: Record<string, Record<string, string[]>>
      order: string[]
    }
    saved.reactions['room-a']['m500'] = ['👍', '👀']
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 2, ...saved }))
    expect(getNativeChatMessageReactions('room-a', 'm1')).toEqual(['👍'])

    toggleNativeChatMessageReaction('room-a', 'm501', '👍')
    expect(getNativeChatMessageReactions('room-a', 'm1')).toEqual([])
    expect(getNativeChatMessageReactions('room-a', 'm2')).toEqual(['👍'])
  })

  it('replays unsaved additions in the order this window made them', () => {
    for (let i = 1; i <= 500; i++) {
      toggleNativeChatMessageReaction('room-a', `m${i}`, '\ud83d\udc4d')
    }
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    toggleNativeChatMessageReaction('room-a', 'm2', '\ud83d\udd25')
    toggleNativeChatMessageReaction('room-a', 'm1', '\ud83d\udd25')
    setItem.mockRestore()

    // Another window updates the newest message, m500.
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as {
      reactions: Record<string, Record<string, string[]>>
      order: string[]
    }
    saved.reactions['room-a']['m500'] = ['\ud83d\udc4d', '\ud83d\udc40']
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 2, ...saved }))
    expect(getNativeChatMessageReactions('room-a', 'm1')).toEqual(['\ud83d\udc4d', '\ud83d\udd25'])

    // m1 and m2 move to the newest end, and m2, added to first, stays older than m1.
    toggleNativeChatMessageReaction('room-a', 'm501', '\ud83d\udc4d')
    const after = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as { order: string[] }
    expect(after.order.indexOf('room-a\u0000m2')).toBeLessThan(
      after.order.indexOf('room-a\u0000m1')
    )
    expect(after.order.indexOf('room-a\u0000m3')).toBeLessThan(
      after.order.indexOf('room-a\u0000m2')
    )
  })

  it('does not drop an unsaved addition that another window saved and then removed', () => {
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    toggleNativeChatMessageReaction('room-a', 'm1', '\ud83d\udd25')
    setItem.mockRestore()

    // Another window saves the same reaction, so this window's addition is carried out.
    const record = (emojis: string[] | null): string =>
      JSON.stringify({
        version: 2,
        reactions: emojis ? { 'room-a': { m1: emojis } } : {},
        order: emojis ? ['room-a\u0000m1'] : []
      })
    localStorage.setItem(STORAGE_KEY, record(['\ud83d\udd25']))
    expect(getNativeChatMessageReactions('room-a', 'm1')).toEqual(['\ud83d\udd25'])

    // That window then removes it.
    localStorage.setItem(STORAGE_KEY, record(null))
    expect(getNativeChatMessageReactions('room-a', 'm1')).toEqual([])

    toggleNativeChatMessageReaction('room-a', 'm2', '\ud83d\udc4d')
    expect(getNativeChatMessageReactions('room-a', 'm1')).toEqual([])
  })

  it('returns the same snapshot for a message whose reactions did not change', () => {
    toggleNativeChatMessageReaction('room-a', 'a1', '👍')
    const before = getNativeChatMessageReactions('room-a', 'a1')
    toggleNativeChatMessageReaction('room-b', 'b1', '🔥')
    expect(getNativeChatMessageReactions('room-a', 'a1')).toBe(before)
  })
})
