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

import { dispatchTerminalZoom, subscribeTerminalZoom } from '@/app-shell/chrome/zoom-dispatch'
import { registerZoomIpcBridge } from './zoom-ipc-bridge'

type Listener = (event?: unknown) => void

type EventTargetStub = {
  addEventListener: (type: string, listener: Listener, capture?: boolean) => void
  removeEventListener: (type: string, listener: Listener, capture?: boolean) => void
  dispatch: (type: string, event?: unknown) => void
}

function createEventTarget(): EventTargetStub {
  const listeners = new Map<string, Set<Listener>>()
  const key = (type: string, capture?: boolean): string => `${type}:${capture ? '1' : '0'}`
  return {
    addEventListener(type, listener, capture) {
      const k = key(type, capture)
      let set = listeners.get(k)
      if (!set) {
        set = new Set()
        listeners.set(k, set)
      }
      set.add(listener)
    },
    removeEventListener(type, listener, capture) {
      listeners.get(key(type, capture))?.delete(listener)
    },
    dispatch(type, event) {
      for (const capture of [true, false]) {
        for (const listener of listeners.get(key(type, capture)) ?? []) {
          listener(event)
        }
      }
    }
  }
}

class FakeElement {
  private readonly attrs: Set<string>

  constructor(attrs: string[] = []) {
    this.attrs = new Set(attrs)
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name)
  }

  closest(selector: string): object | null {
    return selector === '[data-native-chat-root]' && this.attrs.has('data-native-chat-root')
      ? {}
      : null
  }
}

class FakeIFrame extends FakeElement {}

const uiSet = vi.fn(() => Promise.resolve())
const setSandboxedFrameFocused = vi.fn()
let windowEvents: EventTargetStub
let documentEvents: EventTargetStub
let documentStub: EventTargetStub & { activeElement: FakeElement | null }
let unsubs: (() => void)[] = []

beforeEach(() => {
  windowEvents = createEventTarget()
  documentEvents = createEventTarget()
  documentStub = {
    ...documentEvents,
    activeElement: new FakeElement(['data-native-chat-root'])
  }
  vi.stubGlobal('Element', FakeElement)
  vi.stubGlobal('HTMLIFrameElement', FakeIFrame)
  vi.stubGlobal('window', {
    ...windowEvents,
    api: { ui: { getZoomLevel: () => 0, set: uiSet, setSandboxedFrameFocused } }
  })
  vi.stubGlobal('document', documentStub)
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

it('mirrors sandboxed iframe focus on main-window blur and ignores non-sandboxed elements', () => {
  documentStub.activeElement = new FakeElement()
  windowEvents.dispatch('blur')
  expect(setSandboxedFrameFocused).not.toHaveBeenCalled()

  documentStub.activeElement = new FakeIFrame()
  windowEvents.dispatch('blur')
  expect(setSandboxedFrameFocused).not.toHaveBeenCalled()

  documentStub.activeElement = new FakeIFrame(['sandbox'])
  windowEvents.dispatch('blur')
  expect(setSandboxedFrameFocused).toHaveBeenCalledTimes(1)
  expect(setSandboxedFrameFocused).toHaveBeenLastCalledWith(true)
})

it('clears sandboxed iframe focus on window focus and non-sandboxed document focusin', () => {
  documentStub.activeElement = new FakeIFrame(['sandbox'])
  windowEvents.dispatch('blur')
  expect(setSandboxedFrameFocused).toHaveBeenLastCalledWith(true)

  windowEvents.dispatch('focus')
  expect(setSandboxedFrameFocused).toHaveBeenLastCalledWith(false)

  windowEvents.dispatch('blur')
  expect(setSandboxedFrameFocused).toHaveBeenLastCalledWith(true)

  documentEvents.dispatch('focusin', { target: new FakeIFrame(['sandbox']) })
  expect(setSandboxedFrameFocused).toHaveBeenLastCalledWith(true)

  documentEvents.dispatch('focusin', { target: new FakeElement() })
  expect(setSandboxedFrameFocused).toHaveBeenLastCalledWith(false)
})

it('clears sandboxed iframe focus on outer-window keydown without invoking secondary zoom handling', () => {
  focusChatWith(true)
  const zoomDispatched = vi.fn()
  unsubs.push(subscribeTerminalZoom(zoomDispatched))

  documentStub.activeElement = new FakeIFrame(['sandbox'])
  windowEvents.dispatch('blur')
  expect(setSandboxedFrameFocused).toHaveBeenLastCalledWith(true)

  const preventDefault = vi.fn()
  const stopImmediatePropagation = vi.fn()
  windowEvents.dispatch('keydown', {
    key: '=',
    code: 'Equal',
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    isComposing: false,
    getModifierState: () => false,
    preventDefault,
    stopImmediatePropagation,
    target: new FakeElement()
  })

  expect(setSandboxedFrameFocused).toHaveBeenLastCalledWith(false)
  expect(zoomDispatched).not.toHaveBeenCalled()
  expect(applyUIZoom).not.toHaveBeenCalled()
  expect(preventDefault).not.toHaveBeenCalled()
  expect(stopImmediatePropagation).not.toHaveBeenCalled()
})

it('resets sandboxed iframe focus and removes listeners on unsubscribe', () => {
  documentStub.activeElement = new FakeIFrame(['sandbox'])
  windowEvents.dispatch('blur')
  expect(setSandboxedFrameFocused).toHaveBeenLastCalledWith(true)

  for (const unsub of unsubs) {
    unsub()
  }
  unsubs = []

  expect(setSandboxedFrameFocused).toHaveBeenLastCalledWith(false)
  setSandboxedFrameFocused.mockClear()

  windowEvents.dispatch('blur')
  expect(setSandboxedFrameFocused).not.toHaveBeenCalled()
})
