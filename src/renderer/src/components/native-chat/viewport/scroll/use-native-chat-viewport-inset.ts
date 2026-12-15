import { useLayoutEffect, type RefObject } from 'react'
import { observeElementRect, type Virtualizer } from '@tanstack/react-virtual'

export const NATIVE_CHAT_VIEWPORT_ATTR = 'data-native-chat-viewport'
export const NATIVE_CHAT_DOCK_TRANSCRIPT_ATTR = 'data-native-chat-dock-transcript'
export const NATIVE_CHAT_VIEWPORT_BOTTOM_INSET_VAR = '--native-chat-viewport-bottom-inset'
export const NATIVE_CHAT_SCROLLBAR_TRACK_RESERVE_VAR = '--native-chat-scrollbar-track-reserve'

const OVERLAY_TRACK_MIN = 'calc(var(--spacing) * 3)'

/** The unextended readable viewport wrapper around an opted-in transcript scroller, or the scroller itself. */
export function nativeChatReadableViewport(
  scroller: Element | null | undefined
): HTMLElement | null {
  if (!scroller) {
    return null
  }
  const parent = scroller.parentElement
  if (parent instanceof HTMLElement && parent.hasAttribute(NATIVE_CHAT_VIEWPORT_ATTR)) {
    return parent
  }
  return scroller instanceof HTMLElement ? scroller : null
}

/** Readable transcript height `H`, excluding the downward extension beneath the dock. */
export function nativeChatReadableViewportHeight(scroller: HTMLElement): number {
  return (nativeChatReadableViewport(scroller) ?? scroller).clientHeight
}

/** Readable transcript rectangle, excluding the dock and the worker chip band the transcript is clipped under. */
export function nativeChatReadableViewportRect(scroller: Element): DOMRect {
  const rect = (nativeChatReadableViewport(scroller) ?? scroller).getBoundingClientRect()
  const chipRoom =
    Number.parseFloat(
      getComputedStyle(scroller).getPropertyValue('--native-chat-worker-chip-room')
    ) || 0
  return chipRoom > 0
    ? new DOMRect(rect.x, rect.y, rect.width, Math.max(0, rect.height - chipRoom))
    : rect
}

/** TanStack Virtualizer rect observer that reports the readable wrapper's height while keeping the scroller's inner width. */
export function observeNativeChatReadableViewportRect<TItemElement extends Element>(
  instance: Virtualizer<HTMLDivElement, TItemElement>,
  cb: (rect: { width: number; height: number }) => void
): void | (() => void) {
  const scroller = instance.scrollElement
  const targetWindow = instance.targetWindow
  if (!scroller || !targetWindow) {
    return
  }
  const readable = nativeChatReadableViewport(scroller)
  if (!readable || readable === scroller) {
    return observeElementRect(instance, cb)
  }
  const report = (): void => {
    cb({
      width: Math.round(scroller.clientWidth),
      height: Math.round(readable.clientHeight)
    })
  }
  report()
  if (!targetWindow.ResizeObserver) {
    return () => {}
  }
  let frameId: number | null = null
  const observer = new targetWindow.ResizeObserver(() => {
    if (instance.options.useAnimationFrameWithResizeObserver) {
      if (frameId !== null) {
        targetWindow.cancelAnimationFrame(frameId)
      }
      frameId = targetWindow.requestAnimationFrame(() => {
        frameId = null
        report()
      })
    } else {
      report()
    }
  })
  observer.observe(readable, { box: 'content-box' })
  return () => {
    observer.disconnect()
    if (frameId !== null) {
      targetWindow.cancelAnimationFrame(frameId)
    }
  }
}

function closestOwnDock(pane: HTMLElement): HTMLElement | null {
  for (const dock of pane.querySelectorAll<HTMLElement>('[data-native-chat-dock]')) {
    if (dock.closest('[data-native-chat-root]') === pane) {
      return dock
    }
  }
  return null
}

/** Measures `D = max(0, pane.bottom - wrapper.bottom)` into CSS variables so the inner scroller can
 *  extend to the pane bottom while the readable wrapper, dock fit, and virtualizer keep height `H`. */
export function useNativeChatViewportInset({
  viewportRef,
  scrollRef,
  enabled,
  isVisible
}: {
  viewportRef: RefObject<HTMLDivElement | null>
  scrollRef: RefObject<HTMLDivElement | null>
  enabled: boolean
  isVisible: boolean
}): void {
  useLayoutEffect(() => {
    if (!enabled) {
      return
    }
    const wrapper = viewportRef.current
    const dockTranscript = wrapper?.closest<HTMLElement>(`[${NATIVE_CHAT_DOCK_TRANSCRIPT_ATTR}]`)
    const pane = dockTranscript?.closest<HTMLElement>('[data-native-chat-root]') ?? null
    const scroller = scrollRef.current
    if (!wrapper || !dockTranscript || !pane || !scroller) {
      return
    }
    // The mask hides the transcript under the dock but keeps its hit-testing (so wheel input there
    // still scrolls); presses on that hidden content must not reach links, menus or selections.
    // Window capture runs before any ancestor's capture handler, such as the pane's context menu.
    const blockHidden = (event: MouseEvent): void => {
      const target = event.target
      if (
        target !== scroller &&
        target instanceof Node &&
        scroller.contains(target) &&
        event.clientY > nativeChatReadableViewportRect(scroller).bottom
      ) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    const presses = new AbortController()
    const pressEvents = [
      'pointerdown',
      'mousedown',
      'click',
      'auxclick',
      'dblclick',
      'contextmenu'
    ] as const
    for (const type of pressEvents) {
      scroller.ownerDocument.defaultView?.addEventListener(type, blockHidden, {
        capture: true,
        signal: presses.signal
      })
    }
    return () => {
      presses.abort()
      wrapper.style.removeProperty(NATIVE_CHAT_VIEWPORT_BOTTOM_INSET_VAR)
      pane.style.removeProperty(NATIVE_CHAT_SCROLLBAR_TRACK_RESERVE_VAR)
    }
  }, [enabled, viewportRef, scrollRef])

  useLayoutEffect(() => {
    if (!enabled || !isVisible) {
      return
    }
    const wrapper = viewportRef.current
    const dockTranscript = wrapper?.closest<HTMLElement>(`[${NATIVE_CHAT_DOCK_TRANSCRIPT_ATTR}]`)
    const pane = dockTranscript?.closest<HTMLElement>('[data-native-chat-root]')
    if (!wrapper || !dockTranscript || !pane) {
      wrapper?.style.removeProperty(NATIVE_CHAT_VIEWPORT_BOTTOM_INSET_VAR)
      return
    }
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    let lastInset: number | null = null
    let lastPaneWidth: number | null = null
    let lastTrackReserve: string | null = null

    const measure = (): void => {
      // Batch all DOM layout reads before any style writes to avoid forced synchronous layout.
      const paneRect = pane.getBoundingClientRect()
      const wrapperRect = wrapper.getBoundingClientRect()
      if (paneRect.height <= 0) {
        return
      }
      const paneOffsetHeight = pane.offsetHeight
      const paneWidth = Math.round(paneRect.width)
      let nextReserve: string | null = null
      if (paneWidth !== lastPaneWidth) {
        const scroller = scrollRef.current
        const classicTrack = scroller
          ? Math.max(0, Math.ceil((scroller.offsetWidth - scroller.clientWidth) / 2))
          : 0
        nextReserve =
          classicTrack > 0 ? `max(${classicTrack}px, ${OVERLAY_TRACK_MIN})` : OVERLAY_TRACK_MIN
      }

      const scale = paneOffsetHeight > 0 ? paneRect.height / paneOffsetHeight : 1
      const divisor = scale > 0.01 ? scale : 1
      // A transcript the dock fit collapsed has nothing to extend.
      const inset =
        wrapperRect.height <= 0
          ? 0
          : Math.max(0, Math.round((paneRect.bottom - wrapperRect.bottom) / divisor))
      if (inset !== lastInset) {
        lastInset = inset
        const insetValue = `${inset}px`
        if (wrapper.style.getPropertyValue(NATIVE_CHAT_VIEWPORT_BOTTOM_INSET_VAR) !== insetValue) {
          wrapper.style.setProperty(NATIVE_CHAT_VIEWPORT_BOTTOM_INSET_VAR, insetValue)
        }
      }
      if (nextReserve !== null) {
        lastPaneWidth = paneWidth
        if (nextReserve !== lastTrackReserve) {
          lastTrackReserve = nextReserve
          if (
            pane.style.getPropertyValue(NATIVE_CHAT_SCROLLBAR_TRACK_RESERVE_VAR) !== nextReserve
          ) {
            pane.style.setProperty(NATIVE_CHAT_SCROLLBAR_TRACK_RESERVE_VAR, nextReserve)
          }
        }
      }
    }

    const observer = new ResizeObserver(measure)
    observer.observe(pane)
    observer.observe(wrapper)
    observer.observe(dockTranscript)
    const dock = closestOwnDock(pane)
    if (dock) {
      observer.observe(dock)
    }
    measure()
    return () => observer.disconnect()
  }, [enabled, isVisible, viewportRef, scrollRef])
}
