// @vitest-environment happy-dom
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { HostInstance } from 'react-native'
import { afterEach, describe, expect, it, vi } from 'vitest'

let keyboardHeight = 0
let keyboardHookCalls = 0

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))
vi.mock('../../../platform/keyboard/keyboard-occlusion', () => ({
  useKeyboardOcclusion: () => ((keyboardHookCalls += 1), keyboardHeight)
}))

import {
  finishInteractiveKeyboardDrag,
  LIVE_KEYBOARD_INSET_CSS_VAR,
  publishChatDismissZonePublisher,
  syncSettledKeyboardInset,
  type BridgeChatDismissZone
} from '../../../mobile-web-shell/bridge/page-geometry/bridge-chat-dismiss-zone'
import { ChatDismissZoneReporter, liveKeyboardBottomPadStyle } from './use-chat-dismiss-zone'
import { connectMobileNativeChatLowerScroll } from '../lower-region/mobile-native-chat-lower-scroll'
import { observeMobileNativeChatResize } from '../transcript/viewport/mobile-native-chat-row-heights'

const roots: Root[] = []
afterEach(() => {
  keyboardHeight = keyboardHookCalls = 0
  Reflect.deleteProperty(globalThis, '__orcaInteractiveKeyboardDrag')
  document.documentElement.style.removeProperty(LIVE_KEYBOARD_INSET_CSS_VAR)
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
const div = (testId?: string, ...kids: Node[]) => {
  const node = document.createElement('div')
  if (testId) {
    node.dataset.testid = testId
  }
  node.append(...kids)
  return node
}
const setDrag = (active: boolean) =>
  Reflect.set(globalThis, '__orcaInteractiveKeyboardDrag', active)
const liveStyle = () => document.documentElement.style
function triggerDragSettled(): void {
  setDrag(false)
  const hook: unknown = Reflect.get(globalThis, '__orcaInteractiveKeyboardDragSettled')
  if (typeof hook === 'function') {
    act(() => hook())
  }
}

function mountComposerHarness(initialHeight: number, withPublisher = true) {
  keyboardHeight = initialHeight
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
  const pendingFrames: FrameRequestCallback[] = []
  const rafSpy = vi
    .spyOn(window, 'requestAnimationFrame')
    .mockImplementation((cb) => pendingFrames.push(cb))
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  const published: (BridgeChatDismissZone | null)[] = []
  publishChatDismissZonePublisher(withPublisher ? (zone) => published.push(zone) : null)

  const composerInput = document.createElement('input')
  const queuedInput = document.createElement('input')
  const bar = div('native-chat-composer', composerInput)
  const inset = div('native-chat-composer-inset', bar)
  const anchor = div(undefined, inset)
  const lowerScroll = div(
    'native-chat-lower-scroll',
    div('queued-card-editor', queuedInput),
    anchor
  )
  const host = div()
  document.body.append(host, div('native-chat-view', lowerScroll))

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

    for (const [top, bottom] of [
      [406, 496],
      [406, 496]
    ] as const) {
      setDrag(true)
      h.setBarRect(550, 640, 648)
      window.dispatchEvent(new Event('resize'))
      h.flushFrames()
      h.setBarRect(top, bottom, bottom + 8)
      triggerDragSettled()
    }
    expect(h.published.at(-1)).toEqual({ composerTop: 406, composerHeight: 98 })

    setDrag(true)
    h.queuedInput.focus()
    h.flushFrames()
    expect(h.published.at(-1)).toEqual({ composerTop: 406, composerHeight: 98 })
    triggerDragSettled()
    expect(h.published.at(-1)).toBeNull()

    setDrag(true)
    h.composerInput.focus()
    triggerDragSettled()
    expect(h.published.at(-1)).toEqual({ composerTop: 406, composerHeight: 98 })
  })

  it('does zero work when ungranted, freezes observers at N=30/300, and holds 0px live padding past didHide until settled 0 commits', () => {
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

    const ungranted = mountComposerHarness(336, false)
    expect(liveKeyboardBottomPadStyle(336, 34)).toEqual({ paddingBottom: 336 })
    for (const n of [30, 300]) {
      for (let i = 0; i < n; i += 1) {
        ungranted.setBarRect(410 - (i % 20), 500 - (i % 20))
        window.dispatchEvent(new Event('resize'))
      }
      const settledHook = Reflect.get(globalThis, '__orcaInteractiveKeyboardDragSettled')
      expect([
        keyboardHookCalls,
        roCallbacks.length,
        ungranted.rafSpy.mock.calls.length,
        settledHook,
        ungranted.published
      ]).toEqual([0, 0, 0, undefined, []])
    }

    const lowerContent = div()
    const lowerViewport = div(undefined, lowerContent)
    const chatRoot = div('native-chat-view', lowerViewport)
    const txViewport = div()
    const txContent = div()
    chatRoot.style.paddingBottom = '336px'
    document.body.append(chatRoot, txViewport, txContent)

    let [geometryCalls, widthCalls, restoreCalls, resizeCalls] = [0, 0, 0, 0]
    const resumedPads: string[] = []
    const liveInset = () => liveStyle().getPropertyValue(LIVE_KEYBOARD_INSET_CSS_VAR)
    const lower = connectMobileNativeChatLowerScroll(lowerViewport, lowerContent, () => {
      geometryCalls += 1
      resumedPads.push(liveInset() || chatRoot.style.paddingBottom)
    })
    const offRowHeights = observeMobileNativeChatResize(
      txViewport,
      txContent,
      { observeWith: () => {}, restoreAll: () => void (restoreCalls += 1) },
      () => void (widthCalls += 1),
      () => void (resizeCalls += 1)
    )
    ungranted.flushFrames()

    for (const n of [30, 300]) {
      geometryCalls = widthCalls = restoreCalls = resizeCalls = 0
      const rafBefore = ungranted.rafSpy.mock.calls.length
      setDrag(true)
      for (let i = 1; i <= n; i += 1) {
        chatRoot.style.paddingBottom = `${336 - (i % 200)}px`
        roCallbacks.forEach((fire) => fire())
      }
      const rafDelta = ungranted.rafSpy.mock.calls.length - rafBefore
      expect([geometryCalls, rafDelta, widthCalls, restoreCalls, resizeCalls]).toEqual([
        0, 0, 0, 0, 0
      ])
      chatRoot.style.paddingBottom = '336px'
      triggerDragSettled()
      ungranted.flushFrames()
      expect([geometryCalls, widthCalls, restoreCalls, resizeCalls]).toEqual([1, 1, 1, 1])
    }

    // Delayed settled 0 past didHide: keeps 0px live padding and frozen layout until settled 0 commits.
    const granted = mountComposerHarness(336)
    chatRoot.style.paddingBottom = '370px'
    resumedPads.length = restoreCalls = 0
    setDrag(true)
    liveStyle().setProperty(LIVE_KEYBOARD_INSET_CSS_VAR, '0px')
    roCallbacks.forEach((fire) => fire())
    finishInteractiveKeyboardDrag(0, false)
    granted.flushFrames()
    const dragFlag = () => Reflect.get(globalThis, '__orcaInteractiveKeyboardDrag')
    expect([liveInset(), dragFlag(), resumedPads, restoreCalls]).toEqual(['0px', true, [], 0])

    chatRoot.style.paddingBottom = '34px'
    granted.setKeyboardHeight(0)
    granted.flushFrames()
    expect([liveInset(), dragFlag(), resumedPads, restoreCalls]).toEqual(['', false, ['34px'], 1])

    // Unchanged reversal settles immediately; deferred shell inset settles via rAF fallback.
    granted.setKeyboardHeight(336)
    setDrag(true)
    liveStyle().setProperty(LIVE_KEYBOARD_INSET_CSS_VAR, '336px')
    finishInteractiveKeyboardDrag(336, true)
    expect(liveInset()).toBe('')

    setDrag(true)
    liveStyle().setProperty(LIVE_KEYBOARD_INSET_CSS_VAR, '0px')
    finishInteractiveKeyboardDrag(0, false)
    syncSettledKeyboardInset(0, true)
    expect(liveInset()).toBe('0px')
    granted.flushFrames()
    expect(liveInset()).toBe('')

    offRowHeights?.()
    lower.dispose()
    while (roots.length > 0) {
      act(() => roots.pop()?.unmount())
    }
    expect(Reflect.get(globalThis, '__orcaInteractiveKeyboardDragSettled')).toBeUndefined()
  })
})
