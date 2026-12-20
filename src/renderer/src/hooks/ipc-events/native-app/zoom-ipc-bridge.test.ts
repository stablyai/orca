import { afterEach, beforeEach, expect, it, vi } from 'vitest'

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
vi.mock('@/lib/workspace/ownership/window-ownership-client', () => ({ isMainWindow: () => true }))

import { dispatchTerminalZoom } from '@/app-shell/chrome/zoom-dispatch'
import { registerZoomIpcBridge } from './zoom-ipc-bridge'

const uiSet = vi.fn(() => Promise.resolve())
let unsubs: (() => void)[] = []

beforeEach(() => {
  vi.stubGlobal('window', { api: { ui: { getZoomLevel: () => 0, set: uiSet } } })
  vi.stubGlobal('document', {
    activeElement: {
      closest: (selector: string) => (selector === '[data-native-chat-root]' ? {} : null)
    }
  })
  unsubs = []
  registerZoomIpcBridge(unsubs)
})

afterEach(() => {
  for (const unsub of unsubs) {
    unsub()
  }
  vi.unstubAllGlobals()
  vi.clearAllMocks()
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

function focusBotItemPaneWith(matchTerminalInterface: boolean): void {
  vi.stubGlobal('document', {
    activeElement: {
      closest: (selector: string) => (selector === '[data-bot-item-pane]' ? {} : null)
    }
  })
  store.state = {
    activeView: 'terminal',
    activeTabType: 'editor',
    settings: { nativeChatAppearance: { matchTerminalInterface } }
  }
}

it('zooms the chat font for in, out, and reset when focused inside a bot item pane', () => {
  focusBotItemPaneWith(false)
  dispatchTerminalZoom('in')
  dispatchTerminalZoom('out')
  dispatchTerminalZoom('reset')
  expect(writeNativeChatFontSize).toHaveBeenNthCalledWith(1, 'increase')
  expect(writeNativeChatFontSize).toHaveBeenNthCalledWith(2, 'decrease')
  expect(writeNativeChatFontSize).toHaveBeenNthCalledWith(3, 'reset')
  expect(applyUIZoom).not.toHaveBeenCalled()
})

it('falls through to UI zoom inside a bot item pane when chat matches the terminal interface', () => {
  focusBotItemPaneWith(true)
  dispatchTerminalZoom('in')
  expect(writeNativeChatFontSize).not.toHaveBeenCalled()
  expect(applyUIZoom).toHaveBeenCalledOnce()
  expect(uiSet).toHaveBeenCalledWith({ uiZoomLevel: expect.any(Number) })
})
