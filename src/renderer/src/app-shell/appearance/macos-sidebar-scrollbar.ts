import { getRendererAppPlatform } from '../platform/renderer-app-platform'

const MACOS_OVERLAY_SCROLLBARS_ATTR = 'data-macos-overlay-scrollbars'
const SIDEBAR_SCROLLING_ATTR = 'data-sidebar-scrolling'

const SIDEBAR_SCROLLBAR_IDLE_MS = 800
const USER_SCROLL_INTENT_MS = 400

const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '])

function isSidebarScroller(target: EventTarget | null): target is HTMLElement {
  return (
    target instanceof HTMLElement &&
    (target.classList.contains('worktree-sidebar-scrollbar') ||
      target.classList.contains('bot-sidebar-scrollbar'))
  )
}

function isEditableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT')
  )
}

function isPointerOnVerticalScrollbar(scroller: HTMLElement, clientX: number): boolean {
  const scrollbarWidth = scroller.offsetWidth - scroller.clientWidth
  if (scrollbarWidth <= 0) {
    return false
  }
  const rect = scroller.getBoundingClientRect()
  const isRtl = getComputedStyle(scroller).direction === 'rtl'
  return isRtl ? clientX <= rect.left + scrollbarWidth : clientX >= rect.right - scrollbarWidth
}

let disposeInstalled: (() => void) | null = null

/** Follow macOS's effective overlay scrollbar style (AppleShowScrollBars / input device) for
 *  the custom sidebar lists while keeping their reserved 8px lane intact. */
export function installMacOverlaySidebarScrollbars(): () => void {
  if (disposeInstalled) {
    return disposeInstalled
  }

  if (getRendererAppPlatform() !== 'darwin' || !document.body) {
    return () => undefined
  }

  const root = document.documentElement
  const host = document.createElement('div')
  host.setAttribute('aria-hidden', 'true')
  // Zero-size clip wrapper keeps the off-screen probe out of hit-testing and capture rects.
  host.style.cssText =
    'position:fixed;top:0;left:0;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none;'
  const probe = document.createElement('div')
  probe.style.cssText = 'width:64px;height:64px;overflow-y:scroll;scrollbar-width:auto;'
  const probeInner = document.createElement('div')
  probeInner.style.cssText = 'width:100%;height:128px;'
  probe.appendChild(probeInner)
  host.appendChild(probe)
  document.body.appendChild(host)

  let lastUserInputAt = -Infinity
  let draggingScroller: HTMLElement | null = null
  let listenersAttached = false
  const hideTimers = new Map<HTMLElement, ReturnType<typeof setTimeout>>()

  const clearAllReveals = (): void => {
    for (const [scroller, timer] of hideTimers) {
      clearTimeout(timer)
      scroller.removeAttribute(SIDEBAR_SCROLLING_ATTR)
    }
    hideTimers.clear()
    if (draggingScroller) {
      draggingScroller.removeAttribute(SIDEBAR_SCROLLING_ATTR)
      draggingScroller = null
    }
  }

  const scheduleHide = (scroller: HTMLElement): void => {
    const existing = hideTimers.get(scroller)
    if (existing !== undefined) {
      clearTimeout(existing)
    }
    const timer = setTimeout(() => {
      hideTimers.delete(scroller)
      if (draggingScroller !== scroller) {
        scroller.removeAttribute(SIDEBAR_SCROLLING_ATTR)
      }
    }, SIDEBAR_SCROLLBAR_IDLE_MS)
    hideTimers.set(scroller, timer)
  }

  const reveal = (scroller: HTMLElement): void => {
    scroller.setAttribute(SIDEBAR_SCROLLING_ATTR, 'true')
    if (draggingScroller !== scroller) {
      scheduleHide(scroller)
    }
  }

  const markUserInput = (): void => {
    lastUserInputAt = performance.now()
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (SCROLL_KEYS.has(event.key) && !isEditableTarget(event.target)) {
      markUserInput()
    }
  }

  const onPointerRelease = (): void => {
    const scroller = draggingScroller
    draggingScroller = null
    window.removeEventListener('pointerup', onPointerRelease)
    window.removeEventListener('pointercancel', onPointerRelease)
    if (scroller && scroller.getAttribute(SIDEBAR_SCROLLING_ATTR) === 'true') {
      scheduleHide(scroller)
    }
  }

  const onPointerDown = (event: PointerEvent): void => {
    if (
      !isSidebarScroller(event.target) ||
      !isPointerOnVerticalScrollbar(event.target, event.clientX)
    ) {
      return
    }
    markUserInput()
    if (draggingScroller && draggingScroller !== event.target) {
      scheduleHide(draggingScroller)
    }
    draggingScroller = event.target
    reveal(event.target)
    window.removeEventListener('pointerup', onPointerRelease)
    window.removeEventListener('pointercancel', onPointerRelease)
    window.addEventListener('pointerup', onPointerRelease, { once: true })
    window.addEventListener('pointercancel', onPointerRelease, { once: true })
  }

  const onScroll = (event: Event): void => {
    if (!isSidebarScroller(event.target)) {
      return
    }
    const scroller = event.target
    const alreadyRevealed = scroller.getAttribute(SIDEBAR_SCROLLING_ATTR) === 'true'
    if (
      draggingScroller !== scroller &&
      !alreadyRevealed &&
      performance.now() - lastUserInputAt > USER_SCROLL_INTENT_MS
    ) {
      return
    }
    reveal(scroller)
  }

  const attachListeners = (): void => {
    if (listenersAttached) {
      return
    }
    listenersAttached = true
    document.addEventListener('wheel', markUserInput, { capture: true, passive: true })
    document.addEventListener('touchmove', markUserInput, { capture: true, passive: true })
    document.addEventListener('keydown', onKeyDown, { capture: true, passive: true })
    document.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true })
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
  }

  const detachListeners = (): void => {
    if (!listenersAttached) {
      return
    }
    listenersAttached = false
    document.removeEventListener('wheel', markUserInput, true)
    document.removeEventListener('touchmove', markUserInput, true)
    document.removeEventListener('keydown', onKeyDown, true)
    document.removeEventListener('pointerdown', onPointerDown, true)
    document.removeEventListener('scroll', onScroll, true)
    window.removeEventListener('pointerup', onPointerRelease)
    window.removeEventListener('pointercancel', onPointerRelease)
    clearAllReveals()
  }

  const syncOverlayMode = (): void => {
    // Native overlay scrollers take 0px of layout width; classic/Always scrollers reserve a gutter.
    const isOverlay = probe.offsetWidth > 0 && probe.offsetWidth - probe.clientWidth === 0
    root.toggleAttribute(MACOS_OVERLAY_SCROLLBARS_ATTR, isOverlay)
    if (isOverlay) {
      attachListeners()
    } else {
      detachListeners()
    }
  }

  syncOverlayMode()

  // Chromium updates native scroller layout live on NSPreferredScrollerStyleDidChangeNotification,
  // resizing probeInner whenever macOS switches between overlay and classic scrollbars.
  const resizeObserver =
    typeof ResizeObserver === 'function' ? new ResizeObserver(syncOverlayMode) : null
  resizeObserver?.observe(probeInner)

  const dispose = (): void => {
    resizeObserver?.disconnect()
    detachListeners()
    host.remove()
    root.removeAttribute(MACOS_OVERLAY_SCROLLBARS_ATTR)
    if (disposeInstalled === dispose) {
      disposeInstalled = null
    }
  }

  disposeInstalled = dispose
  return dispose
}
