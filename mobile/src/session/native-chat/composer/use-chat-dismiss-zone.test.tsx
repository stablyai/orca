// @vitest-environment happy-dom
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { HostInstance } from 'react-native'
import { afterEach, describe, expect, it, vi } from 'vitest'

let keyboardHeight = 0

vi.mock('react-native', () => ({
  Platform: { OS: 'web' }
}))

vi.mock('../../../platform/keyboard/keyboard-occlusion', () => ({
  useKeyboardOcclusion: () => keyboardHeight
}))

import {
  publishChatDismissZonePublisher,
  type BridgeChatDismissZone
} from '../../../mobile-web-shell/bridge/page-geometry/bridge-chat-dismiss-zone'
import { ChatDismissZoneReporter } from './use-chat-dismiss-zone'

const roots: Root[] = []

afterEach(() => {
  keyboardHeight = 0
  Reflect.deleteProperty(globalThis, '__orcaInteractiveKeyboardDrag')
  while (roots.length > 0) {
    act(() => roots.pop()?.unmount())
  }
  publishChatDismissZonePublisher(null)
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function rect(top: number, bottom: number, width = 390): DOMRect {
  return {
    top,
    bottom,
    left: 0,
    right: width,
    width,
    height: Math.max(0, bottom - top),
    x: 0,
    y: top,
    toJSON: () => ({})
  }
}

function mountComposerHarness(initialHeight: number) {
  keyboardHeight = initialHeight
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
  const pendingFrames: FrameRequestCallback[] = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    pendingFrames.push(cb)
    return pendingFrames.length
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})

  const published: (BridgeChatDismissZone | null)[] = []
  publishChatDismissZonePublisher((zone) => published.push(zone))

  const host = document.createElement('div')
  document.body.append(host)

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
  document.body.append(chatView)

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
    composerInput,
    queuedInput,
    setBarRect: (top: number, bottom: number, insetBottom = bottom + 8) => {
      barBounds = rect(top, bottom, 361)
      insetBounds = rect(top - 6, insetBottom, 390)
    },
    setKeyboardHeight: (nextHeight: number) => {
      act(() => root.render(<Harness height={nextHeight} />))
    },
    flushFrames: () => {
      while (pendingFrames.length > 0) {
        const next = pendingFrames.shift()
        act(() => next?.(0))
      }
    },
    triggerDragSettled: () => {
      Reflect.set(globalThis, '__orcaInteractiveKeyboardDrag', false)
      const hook: unknown = Reflect.get(globalThis, '__orcaInteractiveKeyboardDragSettled')
      if (typeof hook === 'function') {
        act(() => hook())
      }
    }
  }
}

describe('ChatDismissZoneReporter', () => {
  it('retains dismiss-zone ownership across positive keyboard height changes without emitting null', () => {
    const h = mountComposerHarness(336)
    h.flushFrames()
    expect(h.published).toEqual([{ composerTop: 410, composerHeight: 98 }])

    // Settled height change (e.g. emoji/accessory bar) updates the zone directly without clearing it.
    h.setBarRect(370, 460, 468)
    h.setKeyboardHeight(376)
    h.flushFrames()
    expect(h.published).toEqual([
      { composerTop: 410, composerHeight: 98 },
      { composerTop: 370, composerHeight: 98 }
    ])
  })

  it('keeps the dismiss zone active across two consecutive drags with stationary reversal', () => {
    const h = mountComposerHarness(336)
    h.flushFrames()
    expect(h.published).toEqual([{ composerTop: 410, composerHeight: 98 }])

    // Drag 1: composer moves transiently during drag, then reverses back to stationary position.
    Reflect.set(globalThis, '__orcaInteractiveKeyboardDrag', true)
    h.setBarRect(550, 640, 648)
    h.setKeyboardHeight(340)
    h.flushFrames()
    // While drag flag is true, neither null nor transient dragged geometry is published.
    expect(h.published).toEqual([{ composerTop: 410, composerHeight: 98 }])

    // Reversal settles at a slightly shifted stationary rect with no new DOM events after flag clear.
    h.setBarRect(406, 496, 504)
    h.triggerDragSettled()
    expect(h.published).toEqual([
      { composerTop: 410, composerHeight: 98 },
      { composerTop: 406, composerHeight: 98 }
    ])

    // Drag 2 immediately after reversal also retains active ownership through settlement.
    Reflect.set(globalThis, '__orcaInteractiveKeyboardDrag', true)
    h.setBarRect(560, 650, 658)
    window.dispatchEvent(new Event('resize'))
    h.flushFrames()
    expect(h.published.at(-1)).toEqual({ composerTop: 406, composerHeight: 98 })

    h.setBarRect(406, 496, 504)
    h.triggerDragSettled()
    expect(h.published).toEqual([
      { composerTop: 410, composerHeight: 98 },
      { composerTop: 406, composerHeight: 98 }
    ])
  })

  it('clears and reconciles the dismiss zone when focus transfers during settlement', () => {
    const h = mountComposerHarness(336)
    h.flushFrames()
    expect(h.published).toEqual([{ composerTop: 410, composerHeight: 98 }])

    // Focus moves to queued-card editor while interactive drag/settlement flag is still active.
    Reflect.set(globalThis, '__orcaInteractiveKeyboardDrag', true)
    h.queuedInput.focus()
    h.flushFrames()
    expect(h.published).toEqual([{ composerTop: 410, composerHeight: 98 }])

    // Clearing the drag flag triggers settlement reconciliation and clears the stale dismiss zone.
    h.triggerDragSettled()
    expect(h.published).toEqual([{ composerTop: 410, composerHeight: 98 }, null])

    // Returning focus to the main composer during a later settlement restores the zone on settle.
    Reflect.set(globalThis, '__orcaInteractiveKeyboardDrag', true)
    h.composerInput.focus()
    h.flushFrames()
    expect(h.published.at(-1)).toBeNull()

    h.triggerDragSettled()
    expect(h.published).toEqual([
      { composerTop: 410, composerHeight: 98 },
      null,
      { composerTop: 410, composerHeight: 98 }
    ])
  })
})
