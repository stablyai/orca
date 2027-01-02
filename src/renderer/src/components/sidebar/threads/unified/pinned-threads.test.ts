import { describe, expect, it, beforeEach } from 'vitest'
import {
  getPinnedThreadKeys,
  isThreadPinned,
  resetPinnedThreadsCacheForTest,
  togglePinnedThread
} from './pinned-threads'

describe('pinned-threads', () => {
  beforeEach(() => {
    const store = new Map<string, string>()
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value)
        },
        removeItem: (key: string) => {
          store.delete(key)
        }
      }
    })
    resetPinnedThreadsCacheForTest()
  })

  it('persists pinned pane keys across cache reloads', () => {
    expect(togglePinnedThread('pane-a')).toBe(true)
    expect(togglePinnedThread('pane-b')).toBe(true)
    expect(isThreadPinned('pane-a')).toBe(true)
    resetPinnedThreadsCacheForTest()
    expect([...getPinnedThreadKeys()]).toEqual(['pane-a', 'pane-b'])
    expect(togglePinnedThread('pane-a')).toBe(false)
    expect([...getPinnedThreadKeys()]).toEqual(['pane-b'])
  })

  it('recovers cleanly from malformed storage payloads', () => {
    globalThis.localStorage.setItem('orca:unifiedThreads:pinned', '{bad json')
    resetPinnedThreadsCacheForTest()
    expect(getPinnedThreadKeys().size).toBe(0)
  })
})
