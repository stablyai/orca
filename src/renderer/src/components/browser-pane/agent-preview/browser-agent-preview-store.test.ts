import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserAgentActivityEvent } from '#shared/browser/automation/browser-agent-activity-contract'
import type { BrowserPage } from '#shared/browser/workspaces/browser-workspace-types'
import {
  browserGuestActivity,
  invalidateBrowserGuestActivity,
  registerBrowserGuestActivity,
  setBrowserGuestVisible,
  unregisterBrowserGuestActivity
} from '@/lib/browser/guest/browser-guest-activity'

type MockStoreState = {
  browserPagesByWorkspace: Record<string, BrowserPage[]>
}

const mockStore = vi.hoisted(() => {
  let state: MockStoreState = { browserPagesByWorkspace: {} }
  const subscribers = new Set<(next: MockStoreState, prev: MockStoreState) => void>()
  return {
    getState: () => state,
    subscribe: (listener: (next: MockStoreState, prev: MockStoreState) => void) => {
      subscribers.add(listener)
      return () => {
        subscribers.delete(listener)
      }
    },
    setState: (next: MockStoreState) => {
      const prev = state
      state = next
      for (const listener of Array.from(subscribers)) {
        listener(state, prev)
      }
    },
    subscriberCount: () => subscribers.size,
    reset: () => {
      state = { browserPagesByWorkspace: {} }
      subscribers.clear()
    }
  }
})

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => mockStore.getState(),
    subscribe: (listener: (next: MockStoreState, prev: MockStoreState) => void) =>
      mockStore.subscribe(listener)
  }
}))

import {
  MAX_PENDING_ACTIVE,
  PENDING_ACTIVE_TTL_MS,
  browserAgentPreviewActions,
  getBrowserAgentPreviewSnapshot,
  startBrowserAgentPreview
} from './browser-agent-preview-store'
import { PREVIEW_LINGER_MS } from './browser-agent-preview-deck'

function makePage(id: string, workspaceId = 'ws-1', worktreeId = 'wt-1'): BrowserPage {
  return {
    id,
    workspaceId,
    worktreeId,
    url: `https://example.com/${id}`,
    title: `Page ${id}`,
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1
  }
}

function makeFakeWebview(): Electron.WebviewTag {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only exercises blur, ownerDocument.activeElement, and getWebContentsId.
  return {
    ownerDocument: { activeElement: null },
    blur: vi.fn(),
    getWebContentsId: () => 100
  } as unknown as Electron.WebviewTag
}

describe('browser-agent-preview-store', () => {
  let emitActivity: ((event: BrowserAgentActivityEvent) => void) | null = null
  let stopPreview: (() => void) | null = null

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    mockStore.reset()
    browserGuestActivity.clear()
    emitActivity = null
    vi.stubGlobal('window', {
      api: {
        browser: {
          onAgentActivity: (cb: (event: BrowserAgentActivityEvent) => void) => {
            emitActivity = cb
            return () => {
              if (emitActivity === cb) {
                emitActivity = null
              }
            }
          }
        }
      }
    })
    stopPreview = startBrowserAgentPreview()
  })

  afterEach(() => {
    stopPreview?.()
    stopPreview = null
    browserGuestActivity.clear()
    mockStore.reset()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('buffers early active events for newly opened tabs and reconciles lazily when the page lands in store', () => {
    expect(mockStore.subscriberCount()).toBe(0)
    expect(getBrowserAgentPreviewSnapshot().shown).toEqual([])

    emitActivity?.({ browserPageId: 'new-tab', worktreeId: 'wt-1', active: true })
    // Not in the deck yet; subscribed lazily only while a pending entry exists.
    expect(getBrowserAgentPreviewSnapshot().deck.cards).toEqual([])
    expect(mockStore.subscriberCount()).toBe(1)

    // Unrelated store updates with the same browserPagesByWorkspace ref keep it pending.
    mockStore.setState({ browserPagesByWorkspace: mockStore.getState().browserPagesByWorkspace })
    expect(getBrowserAgentPreviewSnapshot().deck.cards).toEqual([])
    expect(mockStore.subscriberCount()).toBe(1)

    // Once the renderer registers the new tab, the card joins immediately and the watcher unsubscribes.
    mockStore.setState({ browserPagesByWorkspace: { 'ws-1': [makePage('new-tab')] } })
    expect(getBrowserAgentPreviewSnapshot().shown.map((c) => c.pageId)).toEqual(['new-tab'])
    expect(mockStore.subscriberCount()).toBe(0)
  })

  it('expires ephemeral popups after PENDING_ACTIVE_TTL_MS and detaches the store watcher', () => {
    emitActivity?.({ browserPageId: 'popup-1', worktreeId: 'wt-1', active: true })
    expect(mockStore.subscriberCount()).toBe(1)

    vi.advanceTimersByTime(PENDING_ACTIVE_TTL_MS + 20)
    expect(mockStore.subscriberCount()).toBe(0)

    // A late page matching the expired id must not resurrect an expired popup event.
    mockStore.setState({ browserPagesByWorkspace: { 'ws-1': [makePage('popup-1')] } })
    expect(getBrowserAgentPreviewSnapshot().deck.cards).toEqual([])
    expect(mockStore.subscriberCount()).toBe(0)
  })

  it('clears a pending tab immediately when active: false arrives before the page is registered', () => {
    emitActivity?.({ browserPageId: 'fast-tab', worktreeId: 'wt-1', active: true })
    expect(mockStore.subscriberCount()).toBe(1)

    emitActivity?.({ browserPageId: 'fast-tab', worktreeId: 'wt-1', active: false })
    expect(mockStore.subscriberCount()).toBe(0)

    mockStore.setState({ browserPagesByWorkspace: { 'ws-1': [makePage('fast-tab')] } })
    expect(getBrowserAgentPreviewSnapshot().deck.cards).toEqual([])
  })

  it('caps pending entries at MAX_PENDING_ACTIVE', () => {
    for (let i = 0; i < MAX_PENDING_ACTIVE + 4; i++) {
      emitActivity?.({ browserPageId: `pending-${i}`, worktreeId: 'wt-1', active: true })
    }
    expect(mockStore.subscriberCount()).toBe(1)

    // pending-0 was evicted; pending-4 is the oldest retained pending id.
    mockStore.setState({
      browserPagesByWorkspace: { 'ws-1': [makePage('pending-0'), makePage('pending-4')] }
    })
    expect(getBrowserAgentPreviewSnapshot().shown.map((c) => c.pageId)).toEqual(['pending-4'])
    expect(mockStore.subscriberCount()).toBe(1)

    vi.advanceTimersByTime(PENDING_ACTIVE_TTL_MS + 20)
    expect(mockStore.subscriberCount()).toBe(0)
  })

  it('hides cards when their page becomes visible on screen, ignores unchanged visibility invalidations, and forgets closed pages', () => {
    mockStore.setState({ browserPagesByWorkspace: { 'ws-1': [makePage('p1')] } })
    registerBrowserGuestActivity('p1', makeFakeWebview())
    setBrowserGuestVisible('p1', false)

    emitActivity?.({ browserPageId: 'p1', worktreeId: 'wt-1', active: true })
    expect(getBrowserAgentPreviewSnapshot().shown.map((c) => c.pageId)).toEqual(['p1'])

    // Bringing p1 on screen hides it from shown.
    setBrowserGuestVisible('p1', true)
    const hiddenSnapshot = getBrowserAgentPreviewSnapshot()
    expect(hiddenSnapshot.shown).toEqual([])

    // Unrelated guest invalidation with unchanged visibility keeps the same snapshot reference.
    invalidateBrowserGuestActivity('p1')
    expect(getBrowserAgentPreviewSnapshot()).toBe(hiddenSnapshot)

    // Leaving the page brings the card back.
    setBrowserGuestVisible('p1', false)
    expect(getBrowserAgentPreviewSnapshot().shown.map((c) => c.pageId)).toEqual(['p1'])

    // Pin the deck, close the page in store, and unregister its guest: it must be forgotten cleanly.
    browserAgentPreviewActions.togglePinned()
    mockStore.setState({ browserPagesByWorkspace: {} })
    unregisterBrowserGuestActivity('p1')
    expect(getBrowserAgentPreviewSnapshot().deck.cards).toEqual([])
    expect(getBrowserAgentPreviewSnapshot().shown).toEqual([])
  })

  it('respects dismiss until idle and reaps idle cards after PREVIEW_LINGER_MS', () => {
    mockStore.setState({ browserPagesByWorkspace: { 'ws-1': [makePage('p1')] } })
    emitActivity?.({ browserPageId: 'p1', worktreeId: 'wt-1', active: true })
    expect(getBrowserAgentPreviewSnapshot().shown.map((c) => c.pageId)).toEqual(['p1'])

    browserAgentPreviewActions.dismiss('p1')
    expect(getBrowserAgentPreviewSnapshot().shown).toEqual([])
    expect(getBrowserAgentPreviewSnapshot().deck.dismissed).toEqual(['p1'])

    // Same busy run stays hidden.
    emitActivity?.({ browserPageId: 'p1', worktreeId: 'wt-1', active: true })
    expect(getBrowserAgentPreviewSnapshot().shown).toEqual([])

    // Idle clears dismissal; next active run brings the card back.
    emitActivity?.({ browserPageId: 'p1', worktreeId: 'wt-1', active: false })
    emitActivity?.({ browserPageId: 'p1', worktreeId: 'wt-1', active: true })
    expect(getBrowserAgentPreviewSnapshot().shown.map((c) => c.pageId)).toEqual(['p1'])

    // Going idle lingers, then reaps after PREVIEW_LINGER_MS.
    emitActivity?.({ browserPageId: 'p1', worktreeId: 'wt-1', active: false })
    vi.advanceTimersByTime(PREVIEW_LINGER_MS - 100)
    expect(getBrowserAgentPreviewSnapshot().shown.map((c) => c.pageId)).toEqual(['p1'])
    vi.advanceTimersByTime(200)
    expect(getBrowserAgentPreviewSnapshot().shown).toEqual([])
    expect(getBrowserAgentPreviewSnapshot().deck.cards).toEqual([])
  })

  it('cleans up pending watchers and IPC subscriptions when the last consumer stops', () => {
    emitActivity?.({ browserPageId: 'orphan', worktreeId: 'wt-1', active: true })
    expect(mockStore.subscriberCount()).toBe(1)
    expect(emitActivity).not.toBeNull()

    stopPreview?.()
    stopPreview = null
    expect(mockStore.subscriberCount()).toBe(0)
    expect(emitActivity).toBeNull()
    expect(getBrowserAgentPreviewSnapshot().deck.cards).toEqual([])
  })
})
