// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { beforeEach, expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import { usePanZoomViewport } from '@/components/editor/viewer-viewport/use-pan-zoom-viewport'
import { nativeChatNotesImageName } from './native-chat-media-notes'
import {
  nativeChatAnnotateReason,
  nativeChatNotesCloseBlockedText
} from './native-chat-notes-reasons'
import { handleNativeChatMediaViewportKey } from './native-chat-media-viewport-keys'
import {
  useNativeChatMediaViewerFocus,
  type NativeChatMediaViewerFocusSession
} from './use-native-chat-media-viewer-focus'
import { clearNativeChatComposerDraftsForTests } from '../../drafts/native-chat-draft-reset'

beforeEach(() => {
  clearNativeChatComposerDraftsForTests()
})

it('names a copy of a marked copy by generation, never -notes-notes', () => {
  expect(nativeChatNotesImageName('dashboard.png', undefined)).toBe('dashboard-notes.png')
  expect(nativeChatNotesImageName('dashboard-notes.png', undefined)).toBe('dashboard-notes-2.png')
  expect(nativeChatNotesImageName('dashboard-notes-2.png', undefined)).toBe('dashboard-notes-3.png')
  expect(nativeChatNotesImageName('clip.mov', 1.5)).toBe('clip-1_50s-notes.png')
})

it('says why notes wait, by what the message box is doing', () => {
  const reasons = (['unavailable', 'images', 'editing', 'goal', 'command'] as const).map(
    (blocked) => nativeChatNotesCloseBlockedText(translate, blocked)
  )
  expect(new Set(reasons).size).toBe(5)
  expect(reasons[3]).toContain('Goals')
})

it('makes images over 33 megapixels view-only, with a reason', () => {
  expect(nativeChatAnnotateReason(translate, true, { width: 6000, height: 5500 })).toBeNull()
  expect(nativeChatAnnotateReason(translate, true, { width: 7700, height: 4400 })).toContain(
    '33 megapixels'
  )
  expect(nativeChatAnnotateReason(translate, false, undefined)).not.toBeNull()
})

it('Shift+arrow pans a larger step than arrow', () => {
  const steps: number[] = []
  const viewport = document.createElement('div')
  viewport.addEventListener('wheel', (event) => steps.push(event.deltaX))
  const panZoom = {
    zoomBy: () => {},
    fit: () => {},
    isFitted: false,
    canZoomIn: true,
    canZoomOut: true
  }
  for (const shiftKey of [false, true]) {
    handleNativeChatMediaViewportKey(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields of the key event.
      {
        key: 'ArrowRight',
        shiftKey,
        altKey: false,
        metaKey: false,
        ctrlKey: false,
        target: viewport,
        currentTarget: viewport
      } as unknown as React.KeyboardEvent<HTMLDivElement>,
      { panZoom, annotating: false, onPlace: () => {} }
    )
  }
  expect(steps[1]).toBeGreaterThan(steps[0])
})

it('stepping to another image keeps the opener, and closing returns focus to it', () => {
  const opener = document.createElement('button')
  document.body.append(opener)
  opener.focus()
  const state: NativeChatMediaViewerFocusSession = { opener: null, around: [], bodies: 0 }
  const session = { current: state }
  const event = (): Event => new Event('focus', { cancelable: true })
  // First image: records the opener.
  const first = renderHook(() => useNativeChatMediaViewerFocus(session, () => {}))
  first.result.current.onOpenAutoFocus(event())
  // Step: the next image mounts while focus sits on the page body, then the first unmounts.
  opener.blur()
  const second = renderHook(() => useNativeChatMediaViewerFocus(session, () => {}))
  second.result.current.onOpenAutoFocus(event())
  first.unmount()
  const stepped = event()
  first.result.current.onCloseAutoFocus(stepped)
  expect(stepped.defaultPrevented).toBe(true)
  expect(document.activeElement).not.toBe(opener)
  // Close.
  second.unmount()
  second.result.current.onCloseAutoFocus(event())
  expect(document.activeElement).toBe(opener)
  opener.remove()
})

it('contained pan insets let a zoomed image pan both edges clear of floating top and bottom chrome', () => {
  const originalResizeObserver = globalThis.ResizeObserver
  let notifyResize: (() => void) | null = null
  globalThis.ResizeObserver = class {
    constructor(cb: ResizeObserverCallback) {
      notifyResize = () => cb([], this)
    }
    observe(): void {
      notifyResize?.()
    }
    unobserve(): void {}
    disconnect(): void {}
  }
  try {
    const canvas = document.createElement('div')
    Object.defineProperty(canvas, 'clientWidth', { value: 800, configurable: true })
    Object.defineProperty(canvas, 'clientHeight', { value: 600, configurable: true })
    const { result } = renderHook(() =>
      usePanZoomViewport({
        content: { width: 1000, height: 1000 },
        contain: true,
        fitPadding: 64,
        insets: { top: 44, right: 0, bottom: 64, left: 0 }
      })
    )
    act(() => result.current.setCanvas(canvas))
    act(() => result.current.showActualSize())
    expect(result.current.scale).toBeCloseTo(1, 5)
    // Pan down as far as containment allows: top edge must reach y = 44 (clear of top bar).
    act(() => {
      canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -2000, cancelable: true }))
    })
    expect(result.current.offset?.y).toBeCloseTo(44, 1)
    // Pan up as far as containment allows: bottom edge must reach viewport.height - 64 = 536 (clear of dock).
    act(() => {
      canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 2000, cancelable: true }))
    })
    expect((result.current.offset?.y ?? 0) + 1000).toBeCloseTo(600 - 64, 1)
  } finally {
    globalThis.ResizeObserver = originalResizeObserver
  }
})
