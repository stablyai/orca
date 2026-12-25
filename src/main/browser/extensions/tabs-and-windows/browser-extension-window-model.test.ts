import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ nextId: 100 }))

vi.mock('electron', () => ({
  BrowserWindow: class FakeBrowserWindow extends EventEmitter {
    id = ++state.nextId
    destroyed = false
    webContents = Object.assign(new EventEmitter(), {
      id: this.id + 1000,
      setWindowOpenHandler: vi.fn(),
      getURL: () => 'https://example.com',
      isDestroyed: () => this.destroyed
    })
    isDestroyed = () => this.destroyed
    isFocused = () => false
    isMinimized = () => false
    isFullScreen = () => false
    isMaximized = () => false
    isAlwaysOnTop = () => false
    getBounds = () => ({ x: 0, y: 0, width: 420, height: 640 })
    loadURL = () => Promise.resolve()
  }
}))

vi.mock('../../../window/activation/foreground-activation-policy', () => ({
  isBackgroundLaunch: () => true,
  showWhenAppActive: vi.fn(),
  showWindowWithoutStealingFocus: vi.fn()
}))
vi.mock('../../guest-lifecycle/popups/presentation/native-browser-popup-windows', () => ({
  markNativeBrowserPopupWindow: vi.fn()
}))
vi.mock('../api-runtime/browser-extension-api-host', () => ({
  emitBrowserExtensionEvent: vi.fn()
}))
vi.mock('../api-runtime/browser-extension-contexts', () => ({
  syncBrowserExtensionActiveTabs: vi.fn()
}))
vi.mock('../../guest-lifecycle/input/browser-guest-input-gesture', () => ({
  recordBrowserSessionInput: vi.fn()
}))

import {
  createBrowserExtensionPopout,
  listPopoutWindowsInSession
} from './browser-extension-window-model'

describe('browser-extension-window-model popout session index', () => {
  it('isolates popouts per session, skips destroyed windows, and cleans up on close', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: opaque session keys for WeakMap lookup.
    const sessA = { name: 'a' } as unknown as Electron.Session
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: opaque session keys for WeakMap lookup.
    const sessB = { name: 'b' } as unknown as Electron.Session

    const winA1 = createBrowserExtensionPopout(sessA, {
      url: 'https://a1.example',
      type: 'popup',
      presentation: 'unfocused'
    })
    const winA2 = createBrowserExtensionPopout(sessA, {
      url: 'https://a2.example',
      type: 'popup',
      presentation: 'unfocused'
    })
    const winB1 = createBrowserExtensionPopout(sessB, {
      url: 'https://b1.example',
      type: 'popup',
      presentation: 'unfocused'
    })

    expect(listPopoutWindowsInSession(sessA)).toEqual([winA1, winA2])
    expect(listPopoutWindowsInSession(sessB)).toEqual([winB1])

    // Destroyed window is skipped even before `closed` fires.
    Object.assign(winA1, { destroyed: true })
    expect(listPopoutWindowsInSession(sessA)).toEqual([winA2])

    // Closing removes popouts from their session without disturbing other sessions.
    winA1.emit('closed')
    winA2.emit('closed')
    expect(listPopoutWindowsInSession(sessA)).toEqual([])
    expect(listPopoutWindowsInSession(sessB)).toEqual([winB1])

    winB1.emit('closed')
    expect(listPopoutWindowsInSession(sessB)).toEqual([])
  })
})
