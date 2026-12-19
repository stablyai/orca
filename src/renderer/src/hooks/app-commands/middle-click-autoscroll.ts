import { useEffect } from 'react'
import { BROWSER_ANNOTATE_SURFACE_ATTRIBUTE } from '@/components/browser-pane/annotate/palette/annotate-esc-ownership'
import { findEditablePrimarySelectionPasteTarget } from '@/lib/clipboard/primary-selection/primary-selection-paste'
import {
  getMiddleClickAutoscrollScrollPosition,
  MIDDLE_CLICK_AUTOSCROLL_DEAD_ZONE_PX
} from './middle-click-autoscroll-model'

const BROWSER_PAGE_SURFACE_SELECTOR = `webview, [data-browser-page-viewport-id], [data-browser-page-mouse-history], [data-browser-page-scroller], [${BROWSER_ANNOTATE_SURFACE_ATTRIBUTE}]`

// Elements that already own middle-click (links, tabs, buttons) between the pointer and its scroller.
const INTERACTIVE_SELECTOR =
  'a[href], button, input, textarea, select, summary, [role="tab"], [role="button"], [role="menuitem"], [role="option"]'

// Opt-in scrollers (native chat transcript) take one synthetic wheel per direction (see onFrame).
const WHEEL_GESTURE_ATTRIBUTE = 'data-middle-click-autoscroll-wheel-gesture'

function isScrollableElement(element: HTMLElement): boolean {
  const maxScrollLeft = element.scrollWidth - element.clientWidth
  const maxScrollTop = element.scrollHeight - element.clientHeight
  if (maxScrollLeft <= 0 && maxScrollTop <= 0) {
    return false
  }
  // Monaco scrolls an overflow:hidden element through scrollTop/scrollLeft writes.
  if (element.classList.contains('monaco-scrollable-element')) {
    return true
  }
  const style = getComputedStyle(element)
  const scrolls = (overflow: string, max: number): boolean =>
    max > 0 && (overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay')
  return scrolls(style.overflowY, maxScrollTop) || scrolls(style.overflowX, maxScrollLeft)
}

function isScrollbarPart(element: Element): boolean {
  return (
    element.matches('[data-slot="scroll-area-scrollbar"], [data-slot="scroll-area-thumb"]') ||
    (element.classList.contains('scrollbar') &&
      element.parentElement?.classList.contains('monaco-scrollable-element') === true)
  )
}

/** Innermost scroller under the target, unless a surface that owns middle-click intervenes. */
export function findMiddleClickAutoscrollScroller(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) {
    return null
  }
  // Browser guests: no host DOM scroller and no synchronous guest link/scroll probe (local
  // webview input is native; streamed middle presses are forwarded verbatim to the guest).
  if (target.closest(BROWSER_PAGE_SURFACE_SELECTOR) !== null) {
    return null
  }
  // Terminal panes begin owner-aware autoscroll from their own middle-click handler
  // (resolveTerminalMiddleClickOwner); generic capture must not claim their surface first.
  if (target.closest('.xterm') !== null) {
    return null
  }
  if (findEditablePrimarySelectionPasteTarget(target) !== null) {
    return null
  }
  let element: HTMLElement | null = target instanceof HTMLElement ? target : target.parentElement
  while (element) {
    if (element.matches(INTERACTIVE_SELECTOR) || isScrollbarPart(element)) {
      return null
    }
    if (isScrollableElement(element)) {
      return element
    }
    element = element.parentElement
  }
  return null
}

/** Pixel scroll read/write for one session; DOM scrollers use plain scrollTop/scrollLeft. */
export type MiddleClickAutoscrollScrollTarget = {
  read: () => { scrollLeft: number; scrollTop: number; maxScrollLeft: number; maxScrollTop: number }
  write: (position: { scrollLeft: number; scrollTop: number }) => void
}

function domScrollTarget(element: HTMLElement): MiddleClickAutoscrollScrollTarget {
  return {
    read: () => ({
      scrollLeft: element.scrollLeft,
      scrollTop: element.scrollTop,
      maxScrollLeft: element.scrollWidth - element.clientWidth,
      maxScrollTop: element.scrollHeight - element.clientHeight
    }),
    write: (position) => {
      element.scrollTop = position.scrollTop
      element.scrollLeft = position.scrollLeft
    }
  }
}

type AutoscrollSession = {
  scroller: HTMLElement
  scrollTarget: MiddleClickAutoscrollScrollTarget
  ownerWindow: Window
  anchorX: number
  anchorY: number
  pointerX: number
  pointerY: number
  lastWheelDirection: number
  indicator: HTMLElement
  arrows: { up: HTMLElement; down: HTMLElement; left: HTMLElement; right: HTMLElement }
}

let session: AutoscrollSession | null = null
let frameId: number | null = null
let lastFrameTime: number | null = null
// Button whose press cancelled a session; its follow-ups must not reach target handlers.
let cancellingButton: number | null = null

export function cancelMiddleClickAutoscroll(): void {
  session?.ownerWindow.cancelAnimationFrame(frameId ?? 0)
  session?.indicator.remove()
  session = null
  cancellingButton = null
}

// Consumes a follow-up of the cancelling press; the click/auxclick ends it except for right-button contextmenu.
function consumeCancellingEvent(event: MouseEvent, terminalFollowup: boolean): boolean {
  if (cancellingButton === null || event.button !== cancellingButton) {
    return false
  }
  cancellingButton = terminalFollowup && event.button !== 2 ? null : cancellingButton
  event.preventDefault()
  event.stopPropagation()
  return true
}

function createIndicator(ownerDocument: Document, anchorX: number, anchorY: number) {
  const indicator = ownerDocument.createElement('div')
  indicator.dataset.middleClickAutoscrollIndicator = ''
  indicator.setAttribute('aria-hidden', 'true')
  indicator.style.cssText = `position:fixed;left:${anchorX}px;top:${anchorY}px;width:40px;height:40px;transform:translate(-50%,-50%);border-radius:9999px;border:1px solid var(--border);background:var(--popover);color:var(--popover-foreground);box-shadow:var(--shadow-floating);pointer-events:none;z-index:9999`
  const makeArrow = (label: string, css: string): HTMLElement => {
    const arrow = ownerDocument.createElement('span')
    arrow.textContent = label
    arrow.style.cssText = `position:absolute;font-size:9px;line-height:1;opacity:.25;${css}`
    indicator.appendChild(arrow)
    return arrow
  }
  const arrows = {
    up: makeArrow('▲', 'top:3px;left:50%;transform:translateX(-50%)'),
    down: makeArrow('▼', 'bottom:3px;left:50%;transform:translateX(-50%)'),
    left: makeArrow('◀', 'left:4px;top:50%;transform:translateY(-50%)'),
    right: makeArrow('▶', 'right:4px;top:50%;transform:translateY(-50%)')
  }
  const dot = ownerDocument.createElement('span')
  dot.style.cssText =
    'position:absolute;left:50%;top:50%;width:4px;height:4px;border-radius:9999px;background:currentColor;transform:translate(-50%,-50%)'
  indicator.appendChild(dot)
  ownerDocument.body.appendChild(indicator)
  return { indicator, arrows }
}

function updateArrows(): void {
  if (!session) {
    return
  }
  const dy = session.pointerY - session.anchorY
  const dx = session.pointerX - session.anchorX
  session.arrows.up.style.opacity = dy < -MIDDLE_CLICK_AUTOSCROLL_DEAD_ZONE_PX ? '1' : '0.25'
  session.arrows.down.style.opacity = dy > MIDDLE_CLICK_AUTOSCROLL_DEAD_ZONE_PX ? '1' : '0.25'
  session.arrows.left.style.opacity = dx < -MIDDLE_CLICK_AUTOSCROLL_DEAD_ZONE_PX ? '1' : '0.25'
  session.arrows.right.style.opacity = dx > MIDDLE_CLICK_AUTOSCROLL_DEAD_ZONE_PX ? '1' : '0.25'
}

function onFrame(timestamp: number): void {
  frameId = null
  if (!session) {
    return
  }
  if (!session.scroller.isConnected) {
    cancelMiddleClickAutoscroll()
    return
  }
  const elapsedMs = lastFrameTime === null ? 0 : timestamp - lastFrameTime
  lastFrameTime = timestamp
  const current = session.scrollTarget.read()
  const next = getMiddleClickAutoscrollScrollPosition({
    anchorX: session.anchorX,
    anchorY: session.anchorY,
    pointerX: session.pointerX,
    pointerY: session.pointerY,
    scrollLeft: current.scrollLeft,
    scrollTop: current.scrollTop,
    maxScrollLeft: current.maxScrollLeft,
    maxScrollTop: current.maxScrollTop,
    elapsedMs
  })
  if (next) {
    const direction = Math.sign(next.scrollTop - current.scrollTop)
    if (
      direction !== 0 &&
      direction !== session.lastWheelDirection &&
      session.scroller.hasAttribute(WHEEL_GESTURE_ATTRIBUTE)
    ) {
      session.lastWheelDirection = direction
      session.scroller.dispatchEvent(
        new WheelEvent('wheel', {
          deltaY: direction < 0 ? -100 : 100,
          bubbles: true,
          cancelable: true
        })
      )
    }
    session.scrollTarget.write(next)
    updateArrows()
  } else {
    // No movement this frame (e.g. clamped at an edge): still let the target clear blocked remainders.
    session.scrollTarget.write(current)
  }
  frameId = session.ownerWindow.requestAnimationFrame(onFrame)
}

/** Begin (or replace) a session; surface-specific owners call this after their own checks. */
export function beginMiddleClickAutoscroll(args: {
  scroller: HTMLElement
  scrollTarget?: MiddleClickAutoscrollScrollTarget
  clientX: number
  clientY: number
}): boolean {
  const ownerWindow = args.scroller.ownerDocument.defaultView
  if (!ownerWindow || !args.scroller.isConnected) {
    return false
  }
  cancelMiddleClickAutoscroll()
  const { indicator, arrows } = createIndicator(
    args.scroller.ownerDocument,
    args.clientX,
    args.clientY
  )
  session = {
    scroller: args.scroller,
    scrollTarget: args.scrollTarget ?? domScrollTarget(args.scroller),
    ownerWindow,
    anchorX: args.clientX,
    anchorY: args.clientY,
    pointerX: args.clientX,
    pointerY: args.clientY,
    lastWheelDirection: 0,
    indicator,
    arrows
  }
  lastFrameTime = null
  frameId = ownerWindow.requestAnimationFrame(onFrame)
  return true
}

/** Chrome-style autoscroll on DOM scrollers; the initiating release does not cancel, matching Chrome. */
export function installMiddleClickAutoscroll(targetWindow: Window): () => void {
  const targetDocument = targetWindow.document

  const onMouseDown = (event: MouseEvent): void => {
    if (session) {
      cancelMiddleClickAutoscroll()
      // Consume the cancelling press for every button so target handlers cannot act on it.
      cancellingButton = event.button
      event.preventDefault()
      event.stopPropagation()
      return
    }
    cancellingButton = null
    if (event.button !== 1 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
      return
    }
    const scroller = findMiddleClickAutoscrollScroller(event.target)
    if (!scroller) {
      return
    }
    event.preventDefault()
    beginMiddleClickAutoscroll({ scroller, clientX: event.clientX, clientY: event.clientY })
  }

  const onMouseMove = (event: MouseEvent): void => {
    if (!session) {
      return
    }
    session.pointerX = event.clientX
    session.pointerY = event.clientY
    updateArrows()
  }

  const onMouseUp = (event: MouseEvent): void => {
    // Initiating middle-button release: keep the session armed, block the native paste follow-up.
    if (!consumeCancellingEvent(event, false) && event.button === 1 && session) {
      event.preventDefault()
    }
  }

  // Click/auxclick/contextmenu: cancelling follow-up, or the initiating middle release on auxclick.
  const onClickLike = (event: MouseEvent): void => {
    if (consumeCancellingEvent(event, event.type !== 'contextmenu')) {
      return
    }
    if (event.type === 'auxclick' && event.button === 1 && session) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (session && event.key === 'Escape') {
      cancelMiddleClickAutoscroll()
      event.preventDefault()
      event.stopPropagation()
    }
  }

  const onVisibilityChange = (): void => {
    if (targetDocument.hidden) {
      cancelMiddleClickAutoscroll()
    }
  }

  targetWindow.addEventListener('mousedown', onMouseDown, { capture: true })
  targetWindow.addEventListener('mousemove', onMouseMove, { passive: true })
  targetWindow.addEventListener('mouseup', onMouseUp, { capture: true })
  targetWindow.addEventListener('click', onClickLike, { capture: true })
  targetWindow.addEventListener('auxclick', onClickLike, { capture: true })
  targetWindow.addEventListener('contextmenu', onClickLike, { capture: true })
  targetWindow.addEventListener('keydown', onKeyDown, { capture: true })
  targetWindow.addEventListener('blur', cancelMiddleClickAutoscroll)
  targetDocument.addEventListener('visibilitychange', onVisibilityChange)
  return () => {
    cancelMiddleClickAutoscroll()
    targetWindow.removeEventListener('mousedown', onMouseDown, { capture: true })
    targetWindow.removeEventListener('mousemove', onMouseMove)
    targetWindow.removeEventListener('mouseup', onMouseUp, { capture: true })
    targetWindow.removeEventListener('click', onClickLike, { capture: true })
    targetWindow.removeEventListener('auxclick', onClickLike, { capture: true })
    targetWindow.removeEventListener('contextmenu', onClickLike, { capture: true })
    targetWindow.removeEventListener('keydown', onKeyDown, { capture: true })
    targetWindow.removeEventListener('blur', cancelMiddleClickAutoscroll)
    targetDocument.removeEventListener('visibilitychange', onVisibilityChange)
  }
}

export function useMiddleClickAutoscroll(): void {
  useEffect(() => installMiddleClickAutoscroll(window), [])
}
