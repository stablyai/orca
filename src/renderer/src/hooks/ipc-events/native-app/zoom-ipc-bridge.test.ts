// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted((): { state: Record<string, unknown> } => ({ state: {} }))
vi.mock('../../../store/index', () => ({
  useAppStore: { getState: () => store.state }
}))
const writeNativeChatFontSize = vi.hoisted(() => vi.fn(() => Promise.resolve()))
vi.mock('@/components/native-chat/appearance/native-chat-font-size-write', () => ({
  writeNativeChatFontSize
}))
const applyUIZoom = vi.hoisted(() => vi.fn())
vi.mock('@/app-shell/chrome/ui-zoom', () => ({ applyUIZoom }))
vi.mock('@/app-shell/chrome/zoom-events', () => ({ dispatchZoomLevelChanged: vi.fn() }))
vi.mock('@/components/editor/viewer-viewport/viewer-zoom-request', () => ({
  requestViewerZoom: () => false,
  requestFrontDialogViewerZoom: () => false
}))
const windowKind = vi.hoisted(() => ({ main: true }))
vi.mock('@/lib/workspace/ownership/window-ownership-client', () => ({
  isMainWindow: () => windowKind.main
}))

import { dispatchTerminalZoom } from '@/app-shell/chrome/zoom-dispatch'
import { installAppKeyboardRouter } from '@/lib/keyboard/app-keyboard-router'
import { registerZoomIpcBridge } from './zoom-ipc-bridge'

const uiSet = vi.fn(() => Promise.resolve())
const api = { ui: { getZoomLevel: () => 0, set: uiSet } }
let unsubs: (() => void)[] = []

afterEach(() => {
  for (const unsub of unsubs) {
    unsub()
  }
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('chat zoom target', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { api })
    vi.stubGlobal('document', {
      activeElement: {
        closest: (selector: string) => (selector === '[data-native-chat-root]' ? {} : null)
      }
    })
    unsubs = []
    registerZoomIpcBridge(unsubs)
  })

  function focusChatWith(matchTerminalInterface: boolean): void {
    store.state = {
      activeView: 'terminal',
      activeTabType: 'terminal',
      settings: { nativeChatAppearance: { matchTerminalInterface } }
    }
  }

  it('zooms the chat font when chat owns its text size', () => {
    focusChatWith(false)
    dispatchTerminalZoom('in')
    expect(writeNativeChatFontSize).toHaveBeenCalledWith('increase')
    expect(applyUIZoom).not.toHaveBeenCalled()
  })

  it('falls through to UI zoom when chat matches the terminal interface', () => {
    focusChatWith(true)
    dispatchTerminalZoom('in')
    expect(writeNativeChatFontSize).not.toHaveBeenCalled()
    expect(applyUIZoom).toHaveBeenCalledOnce()
    expect(uiSet).toHaveBeenCalledWith({ uiZoomLevel: expect.any(Number) })
  })
})

describe('secondary window keyboard zoom', () => {
  beforeEach(() => {
    windowKind.main = false
    // The secondary branch listens on the real window, so add the preload API rather than stub the window.
    Object.assign(window, { api })
    store.state = {
      activeView: 'tasks',
      keybindings: { 'zoom.in': ['F2'], 'zoom.out': ['Shift+F2'], 'zoom.reset': ['F12'] }
    }
    installAppKeyboardRouter()
    unsubs = []
    registerZoomIpcBridge(unsubs)
  })

  afterEach(() => {
    windowKind.main = true
    Reflect.deleteProperty(window, 'api')
  })

  function press(input: KeyboardEventInit): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...input })
    window.dispatchEvent(event)
    return event
  }

  it('zooms from bare and Shift function keys but leaves plain typing alone', () => {
    expect(press({ key: 'F2', code: 'F2' }).defaultPrevented).toBe(true)
    expect(applyUIZoom.mock.lastCall?.[0]).toBeGreaterThan(0)
    expect(press({ key: 'F2', code: 'F2', shiftKey: true }).defaultPrevented).toBe(true)
    expect(applyUIZoom.mock.lastCall?.[0]).toBeLessThan(0)
    expect(press({ key: 'F12', code: 'F12' }).defaultPrevented).toBe(true)
    expect(applyUIZoom).toHaveBeenLastCalledWith(0)
    expect(applyUIZoom).toHaveBeenCalledTimes(3)

    for (const input of [
      { key: 'k', code: 'KeyK' },
      { key: 'K', code: 'KeyK', shiftKey: true }
    ]) {
      expect(press(input).defaultPrevented).toBe(false)
    }
    expect(applyUIZoom).toHaveBeenCalledTimes(3)
  })
})
