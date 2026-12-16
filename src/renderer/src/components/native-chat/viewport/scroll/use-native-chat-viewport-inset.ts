import { useLayoutEffect, type RefObject } from 'react'
import { observeElementRect, type Virtualizer } from '@tanstack/react-virtual'

export const NATIVE_CHAT_VIEWPORT_ATTR = 'data-native-chat-viewport'
export const NATIVE_CHAT_DOCK_TRANSCRIPT_ATTR = 'data-native-chat-dock-transcript'
export const NATIVE_CHAT_VIEWPORT_BOTTOM_INSET_VAR = '--native-chat-viewport-bottom-inset'
export const NATIVE_CHAT_SCROLLBAR_TRACK_RESERVE_VAR = '--native-chat-scrollbar-track-reserve'
// The scroller's own per-side classic track (0 for overlay bars), which the mask keeps unmasked.
export const NATIVE_CHAT_SCROLLBAR_TRACK_VAR = '--native-chat-scrollbar-track'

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

/** Readable transcript rectangle, excluding the dock and the band where the worker chip floats. */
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

/** A press on extended-transcript content hidden under the dock: the mask keeps that content
 *  hit-testable (so wheel input there still scrolls), but it must not act on presses. */
export function isHiddenTranscriptPress(event: MouseEvent): boolean {
  const target = event.target
  if (!(target instanceof Element)) {
    return false
  }
  const scroller = target.closest(`[${NATIVE_CHAT_VIEWPORT_ATTR}] > [data-native-chat-scroll]`)
  return (
    scroller !== null &&
    scroller !== target &&
    event.clientY >
      (nativeChatReadableViewport(scroller) ?? scroller).getBoundingClientRect().bottom
  )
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
    // Presses on transcript content hidden under the dock must not reach links or start selections.
    const blockHidden = (event: MouseEvent): void => {
      if (isHiddenTranscriptPress(event)) {
        event.preventDefault()
        // pointerdown still bubbles so open popovers see an outside press; handlers that respect
        // defaultPrevented (Radix triggers) ignore it.
        if (event.type === 'pointerdown') {
          return
        }
        event.stopPropagation()
        // Outside-dismiss logic (Radix popovers track mousedown and click) still needs the press;
        // hand it one outside any React tree.
        const { type, clientX, clientY, button } = event
        if (type === 'contextmenu') {
          return
        }
        scroller.ownerDocument.documentElement.dispatchEvent(
          new MouseEvent(type, { bubbles: true, clientX, clientY, button })
        )
      }
    }
    const presses = new AbortController()
    const pressEvents = ['pointerdown', 'mousedown', 'click', 'auxclick', 'dblclick'] as const
    for (const type of pressEvents) {
      scroller.addEventListener(type, blockHidden, { capture: true, signal: presses.signal })
    }
    // The pane's context menu takes the press in its own capture handler, above the scroller, so
    // only the window's capture phase runs first; other press types keep their outside listeners.
    scroller.ownerDocument.defaultView?.addEventListener('contextmenu', blockHidden, {
      capture: true,
      signal: presses.signal
    })
    return () => {
      presses.abort()
      wrapper.style.removeProperty(NATIVE_CHAT_VIEWPORT_BOTTOM_INSET_VAR)
      pane.style.removeProperty(NATIVE_CHAT_SCROLLBAR_TRACK_RESERVE_VAR)
      scroller.style.removeProperty(NATIVE_CHAT_SCROLLBAR_TRACK_VAR)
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
      let nextTrack: string | null = null
      if (paneWidth !== lastPaneWidth) {
        const scroller = scrollRef.current
        const classicTrack = scroller
          ? Math.max(0, Math.ceil((scroller.offsetWidth - scroller.clientWidth) / 2))
          : 0
        nextReserve =
          classicTrack > 0 ? `max(${classicTrack}px, ${OVERLAY_TRACK_MIN})` : OVERLAY_TRACK_MIN
        nextTrack = `${classicTrack}px`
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
      const trackTarget = scrollRef.current
      if (
        nextTrack !== null &&
        trackTarget &&
        trackTarget.style.getPropertyValue(NATIVE_CHAT_SCROLLBAR_TRACK_VAR) !== nextTrack
      ) {
        trackTarget.style.setProperty(NATIVE_CHAT_SCROLLBAR_TRACK_VAR, nextTrack)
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
