// @vitest-environment happy-dom
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { HostInstance } from 'react-native'
import { afterEach, describe, expect, it, vi } from 'vitest'

let keyboardHeight = 0
let keyboardHookCalls = 0

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))
vi.mock('../../../platform/keyboard/keyboard-occlusion', () => ({
  useKeyboardOcclusion: () => {
    keyboardHookCalls += 1
    return keyboardHeight
  }
}))

import {
  publishChatDismissZonePublisher,
  type BridgeChatDismissZone
} from '../../../mobile-web-shell/bridge/page-geometry/bridge-chat-dismiss-zone'
import { ChatDismissZoneReporter, liveKeyboardBottomPadStyle } from './use-chat-dismiss-zone'
import { connectMobileNativeChatLowerScroll } from '../lower-region/mobile-native-chat-lower-scroll'
import { observeMobileNativeChatResize } from '../transcript/viewport/mobile-native-chat-row-heights'

const roots: Root[] = []

afterEach(() => {
  keyboardHeight = 0
  keyboardHookCalls = 0
  Reflect.deleteProperty(globalThis, '__orcaInteractiveKeyboardDrag')
  while (roots.length > 0) {
    act(() => roots.pop()?.unmount())
  }
  publishChatDismissZonePublisher(null)
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

const rect = (top: number, bottom: number, width = 390): DOMRect => ({
  top,
  bottom,
  left: 0,
  right: width,
  width,
  height: Math.max(0, bottom - top),
  x: 0,
  y: top,
  toJSON: () => ({})
})

function triggerDragSettled(): void {
  Reflect.set(globalThis, '__orcaInteractiveKeyboardDrag', false)
  const hook: unknown = Reflect.get(globalThis, '__orcaInteractiveKeyboardDragSettled')
  if (typeof hook === 'function') {
    act(() => hook())
  }
}

function mountComposerHarness(initialHeight: number, withPublisher = true) {
  keyboardHeight = initialHeight
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
  const pendingFrames: FrameRequestCallback[] = []
  const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    pendingFrames.push(cb)
    return pendingFrames.length
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})

  const published: (BridgeChatDismissZone | null)[] = []
  publishChatDismissZonePublisher(withPublisher ? (zone) => published.push(zone) : null)

  const host = document.createElement('div')
  const chatView = document.createElement('div')
  chatView.dataset.testid = 'native-chat-view'
  const lowerScroll = document.createElement('div')
  lowerScroll.dataset.testid = 'native-chat-lower-scroll'
  const anchor = document.createElement('div')
  const inset = document.createElement('div')
  inset.dataset.testid = 'native-chat-composer-inset'
  const bar = document.createElement('div')
  bar.dataset.testid = 'native-chat-composer'
  const composerInput = document.createElement('input')
  bar.append(composerInput)
  inset.append(bar)
  anchor.append(inset)

  const queuedEditor = document.createElement('div')
  queuedEditor.dataset.testid = 'queued-card-editor'
  const queuedInput = document.createElement('input')
  queuedEditor.append(queuedInput)
  lowerScroll.append(queuedEditor, anchor)
  chatView.append(lowerScroll)
  document.body.append(host, chatView)

  let barBounds = rect(410, 500, 361)
  let insetBounds = rect(404, 508, 390)
  const clipBounds = rect(0, 508, 390)
  bar.getBoundingClientRect = () => barBounds
  inset.getBoundingClientRect = () => insetBounds
  lowerScroll.getBoundingClientRect = () => clipBounds
  composerInput.focus()

  const root = createRoot(host)
  roots.push(root)
  function Harness({ height }: { readonly height: number }) {
    keyboardHeight = height
    const anchorRef = useRef<HostInstance | null>(null)
    Reflect.set(anchorRef, 'current', anchor)
    return <ChatDismissZoneReporter anchorRef={anchorRef} />
  }
  act(() => root.render(<Harness height={initialHeight} />))

  return {
    published,
    rafSpy,
    composerInput,
    queuedInput,
    setBarRect: (top: number, bottom: number, insetBottom = bottom + 8) => {
      barBounds = rect(top, bottom, 361)
      insetBounds = rect(top - 6, insetBottom, 390)
    },
    setKeyboardHeight: (nextHeight: number) =>
      act(() => root.render(<Harness height={nextHeight} />)),
    flushFrames: () => {
      while (pendingFrames.length > 0) {
        const next = pendingFrames.shift()
        act(() => next?.(0))
      }
    }
  }
}

describe('ChatDismissZoneReporter and interactive drag freeze', () => {
  it('retains ownership across height changes, consecutive reversals, and focus transfer during settlement', () => {
    const h = mountComposerHarness(336)
    h.flushFrames()
    expect(h.published).toEqual([{ composerTop: 410, composerHeight: 98 }])

    h.setBarRect(370, 460, 468)
    h.setKeyboardHeight(376)
    h.flushFrames()
    expect(h.published).toEqual([
      { composerTop: 410, composerHeight: 98 },
      { composerTop: 370, composerHeight: 98 }
    ])

    // Two consecutive drags with stationary reversal retain ownership with 0 intermediate publications.
    for (const [top, bottom] of [
      [406, 496],
      [406, 496]
    ] as const) {
      Reflect.set(globalThis, '__orcaInteractiveKeyboardDrag', true)
      h.setBarRect(550, 640, 648)
      window.dispatchEvent(new Event('resize'))
      h.flushFrames()
      h.setBarRect(top, bottom, bottom + 8)
      triggerDragSettled()
    }
    expect(h.published).toEqual([
      { composerTop: 410, composerHeight: 98 },
      { composerTop: 370, composerHeight: 98 },
      { composerTop: 406, composerHeight: 98 }
    ])

    // Focus transfer during settlement clears stale zone; returning focus restores it on settle.
    Reflect.set(globalThis, '__orcaInteractiveKeyboardDrag', true)
    h.queuedInput.focus()
    h.flushFrames()
    expect(h.published.at(-1)).toEqual({ composerTop: 406, composerHeight: 98 })
    triggerDragSettled()
    expect(h.published.at(-1)).toBeNull()

    Reflect.set(globalThis, '__orcaInteractiveKeyboardDrag', true)
    h.composerInput.focus()
    triggerDragSettled()
    expect(h.published.at(-1)).toEqual({ composerTop: 406, composerHeight: 98 })
  })

  it('does zero work when ungranted (Android/web) and freezes lower-scroll + row-height observers at N=30 and 10N=300', () => {
    const roCallbacks: (() => void)[] = []
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        roCallbacks.push(() => cb([], this))
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)

    // Ungranted (Android / standalone web): 0 keyboard subscriptions, 0 observers, 0 frames at N=30/300.
    const ungranted = mountComposerHarness(336, false)
    expect(liveKeyboardBottomPadStyle(336, 34)).toEqual({ paddingBottom: 336 })
    for (const n of [30, 300]) {
      for (let i = 0; i < n; i += 1) {
        ungranted.setBarRect(410 - (i % 20), 500 - (i % 20))
        window.dispatchEvent(new Event('resize'))
      }
      expect(keyboardHookCalls).toBe(0)
      expect(roCallbacks.length).toBe(0)
      expect(ungranted.rafSpy).not.toHaveBeenCalled()
      expect(Reflect.get(globalThis, '__orcaInteractiveKeyboardDragSettled')).toBeUndefined()
      expect(ungranted.published).toEqual([])
    }

    // Lower-region scroll + row-heights resize freeze during interactive drag at N=30 and 10N=300.
    const chatRoot = document.createElement('div')
    chatRoot.dataset.testid = 'native-chat-view'
    chatRoot.style.paddingBottom = '336px'
    const lowerViewport = document.createElement('div')
    const lowerContent = document.createElement('div')
    lowerViewport.append(lowerContent)
    chatRoot.append(lowerViewport)
    const transcriptViewport = document.createElement('div')
    const transcriptContent = document.createElement('div')
    document.body.append(chatRoot, transcriptViewport, transcriptContent)

    let geometryCalls = 0
    let widthCalls = 0
    let restoreCalls = 0
    let resizeCalls = 0
    const lower = connectMobileNativeChatLowerScroll(lowerViewport, lowerContent, () => {
      geometryCalls += 1
    })
    const offRowHeights = observeMobileNativeChatResize(
      transcriptViewport,
      transcriptContent,
      { observeWith: () => {}, restoreAll: () => void (restoreCalls += 1) },
      () => void (widthCalls += 1),
      () => void (resizeCalls += 1)
    )
    ungranted.flushFrames()

    for (const n of [30, 300]) {
      geometryCalls = 0
      widthCalls = 0
      restoreCalls = 0
      resizeCalls = 0
      const rafBefore = ungranted.rafSpy.mock.calls.length
      Reflect.set(globalThis, '__orcaInteractiveKeyboardDrag', true)
      for (let i = 1; i <= n; i += 1) {
        chatRoot.style.paddingBottom = `${336 - (i % 200)}px`
        roCallbacks.forEach((fire) => fire())
      }
      expect(geometryCalls).toBe(0)
      expect(ungranted.rafSpy.mock.calls.length - rafBefore).toBe(0)
      expect(widthCalls).toBe(0)
      expect(restoreCalls).toBe(0)
      expect(resizeCalls).toBe(0)

      // Single reconciliation on drag exit.
      chatRoot.style.paddingBottom = '336px'
      triggerDragSettled()
      ungranted.flushFrames()
      expect(geometryCalls).toBe(1)
      expect(widthCalls).toBe(1)
      expect(restoreCalls).toBe(1)
      expect(resizeCalls).toBe(1)
    }

    offRowHeights?.()
    lower.dispose()
    expect(Reflect.get(globalThis, '__orcaInteractiveKeyboardDragSettled')).toBeUndefined()
  })
})
