import { describe, expect, it, beforeEach, vi } from 'vitest'
import type { SavedThread, SidebarThread } from '../thread-record'
import type { ThreadRecords } from './thread-sort'
import {
  getPinnedThreadKeys,
  isSidebarThreadPinned,
  isThreadPinned,
  migratePinnedThreads,
  resetPinnedThreadsCacheForTest,
  togglePinnedThread,
  toggleSidebarThreadPin
} from './pinned-threads'

function makeSaved(overrides: Partial<SavedThread> & { key: string; pane: string }): SavedThread {
  return {
    host: 'local',
    workspace: 'ws-1',
    agent: 'claude',
    title: 'Thread',
    at: 0,
    chat: null,
    provider: null,
    ...overrides
  }
}

function makeThread(paneKey: string, saved?: SavedThread): SidebarThread {
  return {
    paneKey,
    paneTitle: 'Thread',
    worktree: {
      id: 'ws-1',
      repoId: 'repo-1',
      path: '/repos/orca',
      head: 'abc',
      branch: 'refs/heads/main',
      isBare: false,
      isMainWorktree: false,
      displayName: 'main',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0
    },
    repo: null,
    tab: {
      id: paneKey,
      ptyId: null,
      worktreeId: 'ws-1',
      title: 'Thread',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 0
    },
    agentType: 'claude',
    currentAgentState: null,
    currentAgentEntry: null,
    responsePreview: '',
    latestTimestamp: 0,
    latestEvent: null,
    events: [],
    unread: false,
    ...(saved ? { saved } : {})
  }
}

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

  it('keeps in-memory pins when localStorage setItem throws', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: () => '[]',
        setItem: () => {
          throw new Error('QuotaExceededError')
        },
        removeItem: () => {}
      }
    })
    resetPinnedThreadsCacheForTest()
    expect(togglePinnedThread('pane-a')).toBe(true)
    expect([...getPinnedThreadKeys()]).toEqual(['pane-a'])
  })

  it('keeps a live-pinned thread pinned across pane close and restore', () => {
    const live = makeThread('pane-1')
    const saved = makeSaved({ key: 'saved-1', pane: 'pane-1' })
    const records: ThreadRecords = new Map([['pane-1', saved]])
    expect(toggleSidebarThreadPin(live, records)).toBe(true)
    const closed = makeThread('history:saved-1', saved)
    expect(isSidebarThreadPinned(closed, getPinnedThreadKeys())).toBe(true)
    expect(toggleSidebarThreadPin(closed)).toBe(false)
    expect(isSidebarThreadPinned(live, getPinnedThreadKeys(), records)).toBe(false)
  })

  it('preserves and migrates a provisional terminal pin when provider session id arrives', () => {
    const provisionalKey = JSON.stringify(['local', 'ws-1', 'terminal', 'claude', 'pane-1'])
    const providerKey = JSON.stringify(['local', 'ws-1', 'terminal', 'claude', 'sess-42'])
    const live = makeThread('pane-1')
    const initialRecords: ThreadRecords = new Map([
      ['pane-1', makeSaved({ key: provisionalKey, pane: 'pane-1', provider: null })]
    ])
    expect(toggleSidebarThreadPin(live, initialRecords)).toBe(true)

    const discoveredRecords: ThreadRecords = new Map([
      ['pane-1', makeSaved({ key: providerKey, pane: 'pane-1', provider: 'sess-42' })]
    ])
    expect(isSidebarThreadPinned(live, getPinnedThreadKeys(), discoveredRecords)).toBe(true)

    migratePinnedThreads([live], discoveredRecords)
    expect([...getPinnedThreadKeys()]).toEqual([`history:${providerKey}`])

    const restored = makeThread(
      'pane-2',
      makeSaved({ key: providerKey, pane: 'pane-2', provider: 'sess-42' })
    )
    expect(isSidebarThreadPinned(restored, getPinnedThreadKeys())).toBe(true)
  })

  it('caches localStorage reads after initial load', () => {
    const getItem = vi.fn(() => '["pane-a"]')
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem,
        setItem: vi.fn(),
        removeItem: vi.fn()
      }
    })
    resetPinnedThreadsCacheForTest()
    expect([...getPinnedThreadKeys()]).toEqual(['pane-a'])
    expect([...getPinnedThreadKeys()]).toEqual(['pane-a'])
    expect(getItem).toHaveBeenCalledTimes(1)
  })
})
