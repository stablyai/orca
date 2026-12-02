// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserChromeShortcutScope } from '../../describe-page/browser-page-types'
import type { useOrcaWindowForegroundFocused } from '@/attention/use-orca-window-foreground-focused'
import { useElementGuestFocus } from './browser-page-guest-focus'
import { useBrowserPageChromeFocus } from './use-browser-page-chrome-focus'

const foregroundHook = vi.hoisted(() => ({ forceEnabled: false }))
vi.mock('@/attention/use-orca-window-foreground-focused', async (importOriginal) => {
  const actual = await importOriginal<{
    useOrcaWindowForegroundFocused: typeof useOrcaWindowForegroundFocused
  }>()
  return {
    ...actual,
    useOrcaWindowForegroundFocused: (enabled: boolean) =>
      actual.useOrcaWindowForegroundFocused(enabled || foregroundHook.forceEnabled)
  }
})
vi.mock('@/store/index', () => ({
  useAppStore: (select: (state: { consumeAddressBarFocusRequest: () => boolean }) => unknown) =>
    select({ consumeAddressBarFocusRequest: () => false })
}))
vi.mock('../../history/use-browser-history-shortcut', () => ({
  useBrowserHistoryShortcut: () => {}
}))
vi.mock('../address-bar/use-browser-address-bar-shortcut', () => ({
  useBrowserAddressBarShortcut: () => {}
}))
vi.mock('../../host-guest/drag/use-webview-drag-passthrough-active', () => ({
  useWebviewDragPassthroughActive: () => false
}))

beforeEach(() => {
  foregroundHook.forceEnabled = false
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { ui: { onFocusBrowserAddressBar: () => () => {} } }
  })
})

afterEach(() => {
  foregroundHook.forceEnabled = false
  vi.restoreAllMocks()
})

it('restores guest DOM focus when its split becomes focused again while the browser tab stays active', () => {
  // Keep window foreground independent of split scope so this tests splitFocused itself.
  foregroundHook.forceEnabled = true
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const guest = document.createElement('input')
  const other = document.createElement('input')
  document.body.append(guest, other)

  const args = {
    browserTabId: 'page-1',
    workspaceId: 'workspace-1',
    isActive: true,
    addressBarInputRef: { current: null }
  }
  const guestRef = { current: guest }
  const { rerender, unmount } = renderHook(
    ({ chromeShortcutScope }: { chromeShortcutScope: BrowserChromeShortcutScope }) => {
      const guestFocus = useElementGuestFocus(guestRef)
      return useBrowserPageChromeFocus({ ...args, chromeShortcutScope, guestFocus })
    },
    { initialProps: { chromeShortcutScope: 'focused' } }
  )

  expect(document.activeElement).toBe(guest)
  rerender({ chromeShortcutScope: 'inactive' })
  other.focus()
  expect(document.activeElement).toBe(other)
  rerender({ chromeShortcutScope: 'focused' })

  expect(document.activeElement).toBe(guest)
  unmount()
  guest.remove()
  other.remove()
})

it('preserves address-bar edit focus when the window blurs and returns', () => {
  let windowFocused = true
  vi.spyOn(document, 'hasFocus').mockImplementation(() => windowFocused)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const guest = document.createElement('input')
  const addressBar = document.createElement('input')
  document.body.append(guest, addressBar)
  const guestRef = { current: guest }
  const addressBarInputRef = { current: addressBar }
  const { unmount } = renderHook(() => {
    const guestFocus = useElementGuestFocus(guestRef)
    return useBrowserPageChromeFocus({
      browserTabId: 'page-1',
      workspaceId: 'workspace-1',
      isActive: true,
      chromeShortcutScope: 'focused',
      addressBarInputRef,
      guestFocus
    })
  })

  expect(document.activeElement).toBe(guest)
  addressBar.value = 'draft'
  addressBar.focus()
  addressBar.setSelectionRange(2, 4)
  windowFocused = false
  act(() => window.dispatchEvent(new Event('blur')))
  expect(document.activeElement).toBe(addressBar)

  windowFocused = true
  act(() => window.dispatchEvent(new Event('focus')))

  expect(document.activeElement).toBe(addressBar)
  expect(addressBar.selectionStart).toBe(2)
  expect(addressBar.selectionEnd).toBe(4)
  unmount()
  guest.remove()
  addressBar.remove()
})

it('waits for a background owned target window before restoring guest focus', () => {
  let windowFocused = false
  vi.spyOn(document, 'hasFocus').mockImplementation(() => windowFocused)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const windowFocus = vi.spyOn(window, 'focus').mockImplementation(() => {})
  const guest = document.createElement('input')
  const other = document.createElement('input')
  document.body.append(guest, other)
  other.focus()
  const focusGuest = vi.fn(() => {
    window.focus()
    guest.focus()
    return true
  })
  const args = {
    browserTabId: 'page-1',
    workspaceId: 'workspace-1',
    isActive: true,
    addressBarInputRef: { current: null },
    guestFocus: { blur: vi.fn(), focus: focusGuest, isAttached: () => true }
  }
  const { unmount } = renderHook(() =>
    useBrowserPageChromeFocus({ ...args, chromeShortcutScope: 'owned-target-focused' })
  )

  expect(windowFocus).not.toHaveBeenCalled()
  expect(focusGuest).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(other)

  windowFocused = true
  act(() => window.dispatchEvent(new Event('focus')))

  expect(windowFocus).toHaveBeenCalledOnce()
  expect(focusGuest).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(guest)
  unmount()
  guest.remove()
  other.remove()
})
