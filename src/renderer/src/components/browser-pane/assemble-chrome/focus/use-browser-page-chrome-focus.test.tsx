// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cancelBrowserFocusRequest,
  queueBrowserFocusRequest
} from '../../host-guest/input/browser-focus'
import { useBrowserPageChromeFocus } from './use-browser-page-chrome-focus'

vi.mock('../../history/use-browser-history-shortcut', () => ({
  useBrowserHistoryShortcut: () => {}
}))
vi.mock('../address-bar/use-browser-address-bar-shortcut', () => ({
  useBrowserAddressBarShortcut: () => {}
}))
vi.mock('../../host-guest/drag/use-webview-drag-passthrough-active', () => ({
  useWebviewDragPassthroughActive: () => false
}))
vi.mock('@/store/actions', () => ({
  appStoreActions: { consumeAddressBarFocusRequest: () => false }
}))

describe('useBrowserPageChromeFocus', () => {
  let attached = false
  const focusGuest = vi.fn(() => true)
  const guestFocus = { blur: () => {}, focus: focusGuest, isAttached: () => attached }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    attached = false
    focusGuest.mockClear()
    Object.assign(window, { api: { ui: { onFocusBrowserAddressBar: () => () => {} } } })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('stops a retry started from a request consumed on mount once that request is cancelled', () => {
    queueBrowserFocusRequest({ pageId: 'page-b', target: 'webview' })
    const { unmount } = renderHook(() =>
      useBrowserPageChromeFocus({
        browserTabId: 'page-b',
        workspaceId: 'bw-b',
        isActive: true,
        // An unfocused split keeps the activation handoff out of the way.
        chromeShortcutScope: 'inactive',
        addressBarInputRef: { current: null },
        guestFocus
      })
    )
    vi.advanceTimersToNextFrame()

    cancelBrowserFocusRequest('page-b')
    attached = true
    for (let frame = 0; frame < 5; frame++) {
      vi.advanceTimersToNextFrame()
    }
    unmount()

    expect(focusGuest).not.toHaveBeenCalled()
  })
})
