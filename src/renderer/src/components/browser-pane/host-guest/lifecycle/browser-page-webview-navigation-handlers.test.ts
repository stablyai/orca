// @vitest-environment happy-dom
import type { MutableRefObject } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { createBrowserPageWebviewNavigationHandlers } from './browser-page-webview-navigation-handlers'

const guest = vi.hoisted(() => ({ url: 'https://example.com/inbox' }))

vi.mock('../metadata/browser-guest-metadata-cache', () => ({
  cachedBrowserGuestMetadata: () => ({ url: guest.url })
}))

const INITIAL_HISTORY = useAppStore.getState().browserUrlHistory

beforeEach(() => {
  useAppStore.setState({ browserUrlHistory: [] })
  guest.url = 'https://example.com/inbox'
})

afterEach(() => {
  useAppStore.setState({ browserUrlHistory: INITIAL_HISTORY })
})

function ref<T>(current: T): MutableRefObject<T> {
  return { current }
}

function createHandlers() {
  return createBrowserPageWebviewNavigationHandlers({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guest metadata cache is mocked, so the handlers never read the element.
    webview: {} as Electron.WebviewTag,
    browserTabId: 'page-1',
    browserTabUrl: guest.url,
    invalidateBrowserAnnotationDocumentRef: ref(vi.fn()),
    recoveryNavigationValidationRef: ref(null),
    activeLoadFailureRef: ref(null),
    lastKnownWebviewUrlRef: ref<string | null>(null),
    addressBarInputRef: ref(null),
    onSetUrlRef: ref(vi.fn()),
    onUpdatePageStateRef: ref(vi.fn()),
    addBrowserHistoryEntryRef: ref(useAppStore.getState().addBrowserHistoryEntry),
    faviconUrlRef: ref(null),
    setAddressBarValue: vi.fn(),
    annotationViewportBridgeTokenRef: ref(''),
    setBrowserOverlayViewport: vi.fn()
  })
}

function visits(url: string): number | undefined {
  return useAppStore.getState().browserUrlHistory.find((entry) => entry.url === url)?.visitCount
}

describe('history visits from webview events', () => {
  it.each([
    {
      name: 'one load with four title changes',
      loads: 1,
      titles: 4,
      visits: 1
    },
    { name: 'two loads with title changes', loads: 2, titles: 3, visits: 2 }
  ])('$name counts $visits visit(s)', ({ loads, titles, visits: expected }) => {
    const handlers = createHandlers()
    for (let load = 0; load < loads; load++) {
      handlers.handleFullDidNavigate({ url: guest.url })
      for (let title = 0; title < titles; title++) {
        handlers.handleTitleUpdate({ title: `Inbox (${title})` })
      }
    }
    expect(visits(guest.url)).toBe(expected)
  })

  it('renames the row on a later title change', () => {
    const handlers = createHandlers()
    handlers.handleFullDidNavigate({ url: guest.url })
    handlers.handleTitleUpdate({ title: 'Inbox' })
    handlers.handleTitleUpdate({ title: 'Inbox (3)' })
    expect(useAppStore.getState().browserUrlHistory[0]?.title).toBe('Inbox (3)')
  })

  it('counts a route change inside the page once, like a load', () => {
    const handlers = createHandlers()
    handlers.handleFullDidNavigate({ url: guest.url })
    handlers.handleTitleUpdate({ title: 'Inbox' })
    guest.url = 'https://example.com/sent'
    handlers.handleDidNavigateInPage({ url: guest.url })
    handlers.handleTitleUpdate({ title: 'Sent' })
    handlers.handleTitleUpdate({ title: 'Sent (1)' })
    expect([visits('https://example.com/inbox'), visits(guest.url)]).toEqual([1, 1])
  })

  it('does not count an in-page event that keeps the same URL', () => {
    const handlers = createHandlers()
    handlers.handleFullDidNavigate({ url: guest.url })
    handlers.handleTitleUpdate({ title: 'Inbox' })
    handlers.handleDidNavigateInPage({ url: guest.url })
    handlers.handleTitleUpdate({ title: 'Inbox (1)' })
    expect(visits(guest.url)).toBe(1)
  })
})
