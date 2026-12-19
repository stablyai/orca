import { useEffect } from 'react'
import { BROWSER_ANNOTATE_SURFACE_ATTRIBUTE } from '@/components/browser-pane/annotate/palette/annotate-esc-ownership'
import { findEditablePrimarySelectionPasteTarget } from '@/lib/clipboard/primary-selection/primary-selection-paste'

const DEAD_ZONE_PX = 8
const SPEED_PX_PER_SECOND_PER_PX = 10
const MAX_SPEED_PX_PER_SECOND = 3200
const MAX_FRAME_MS = 32

const BROWSER_PAGE_SURFACE_SELECTOR = `webview, [data-browser-page-viewport-id], [data-browser-page-mouse-history], [data-browser-page-scroller], [${BROWSER_ANNOTATE_SURFACE_ATTRIBUTE}]`

// Elements that already own middle-click (links, tabs, buttons) between the pointer and its scroller.
const INTERACTIVE_SELECTOR =
  'a[href], button, input, textarea, select, summary, [role="tab"], [role="button"], [role="menuitem"], [role="option"]'

export type MiddleClickAutoscrollPosition = {
  scrollLeft: number
  scrollTop: number
}

/** Chrome-style speed: nothing inside the dead zone, then proportional to distance past it, capped. */
export function getMiddleClickAutoscrollScrollPosition(args: {
  anchorX: number
  anchorY: number
  pointerX: number
  pointerY: number
  scrollLeft: number
  scrollTop: number
  maxScrollLeft: number
  maxScrollTop: number
  elapsedMs: number
}): MiddleClickAutoscrollPosition | null {
  const elapsedMs = Math.max(0, Math.min(MAX_FRAME_MS, args.elapsedMs))
  if (elapsedMs <= 0) {
    return null
  }
  const scrollLeft = stepAxis(
    args.pointerX - args.anchorX,
    args.scrollLeft,
    Math.max(0, args.maxScrollLeft),
    elapsedMs
  )
  const scrollTop = stepAxis(
    args.pointerY - args.anchorY,
    args.scrollTop,
    Math.max(0, args.maxScrollTop),
    elapsedMs
  )
  if (scrollLeft === args.scrollLeft && scrollTop === args.scrollTop) {
    return null
  }
  return { scrollLeft, scrollTop }
}

function stepAxis(offset: number, current: number, max: number, elapsedMs: number): number {
  const distance = Math.abs(offset) - DEAD_ZONE_PX
  if (distance <= 0 || max <= 0) {
    return current
  }
  const speed = Math.min(MAX_SPEED_PX_PER_SECOND, distance * SPEED_PX_PER_SECOND_PER_PX)
  const delta = Math.sign(offset) * speed * (elapsedMs / 1000)
  return Math.max(0, Math.min(max, current + delta))
}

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
  if (element.matches('[data-slot="scroll-area-scrollbar"], [data-slot="scroll-area-thumb"]')) {
    return true
  }
  return (
    element.classList.contains('scrollbar') &&
    element.parentElement?.classList.contains('monaco-scrollable-element') === true
  )
}

/** Innermost scroller under the target, unless a surface that owns middle-click intervenes. */
export function findMiddleClickAutoscrollScroller(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) {
    return null
  }
  if (target.closest(BROWSER_PAGE_SURFACE_SELECTOR) !== null) {
    return null
  }
  // The terminal owns middle-click for primary-selection paste, links and TUI mouse reports.
  if (target.closest('.xterm') !== null) {
    return null
  }
  if (findEditablePrimarySelectionPasteTarget(target) !== null) {
    return null
  }
  let scroller: HTMLElement | null = null
  let element: HTMLElement | null = target instanceof HTMLElement ? target : target.parentElement
  while (element && !scroller) {
    if (isScrollableElement(element)) {
      scroller = element
    }
    element = element.parentElement
  }
  if (!scroller) {
    return null
  }
  for (let element: Element | null = target; element; element = element.parentElement) {
    if (element.matches(INTERACTIVE_SELECTOR) || isScrollbarPart(element)) {
      return null
    }
    if (element === scroller) {
      break
    }
  }
  return scroller
}

type AutoscrollSession = {
  scroller: HTMLElement
  anchorX: number
  anchorY: number
  pointerX: number
  pointerY: number
  indicator: HTMLElement
  arrows: { up: HTMLElement; down: HTMLElement; left: HTMLElement; right: HTMLElement }
}

/** Chrome-style autoscroll on DOM scrollers; the initiating release does not cancel, matching Chrome. */
export function installMiddleClickAutoscroll(targetWindow: Window): () => void {
  const targetDocument = targetWindow.document
  let session: AutoscrollSession | null = null
  let frameId: number | null = null
  let lastFrameTime: number | null = null
  // A cancelling middle-click must not fall through to link/tab/paste follow-ups of that gesture.
  let suppressMiddleFollowup = false

  const cancel = (): void => {
    targetWindow.cancelAnimationFrame(frameId ?? 0)
    frameId = null
    lastFrameTime = null
    session?.indicator.remove()
    session = null
  }

  const createIndicator = (anchorX: number, anchorY: number) => {
    const indicator = targetDocument.createElement('div')
    indicator.dataset.middleClickAutoscrollIndicator = ''
    indicator.setAttribute('aria-hidden', 'true')
    indicator.style.cssText = `position:fixed;left:${anchorX}px;top:${anchorY}px;width:40px;height:40px;transform:translate(-50%,-50%);border-radius:9999px;border:1px solid var(--border);background:var(--popover);color:var(--popover-foreground);box-shadow:var(--shadow-floating);pointer-events:none;z-index:9999`
    const makeArrow = (label: string, css: string): HTMLElement => {
      const arrow = targetDocument.createElement('span')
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
    const dot = targetDocument.createElement('span')
    dot.style.cssText =
      'position:absolute;left:50%;top:50%;width:4px;height:4px;border-radius:9999px;background:currentColor;transform:translate(-50%,-50%)'
    indicator.appendChild(dot)
    targetDocument.body.appendChild(indicator)
    return { indicator, arrows }
  }

  const updateArrows = (): void => {
    if (!session) {
      return
    }
    const dy = session.pointerY - session.anchorY
    const dx = session.pointerX - session.anchorX
    session.arrows.up.style.opacity = dy < -DEAD_ZONE_PX ? '1' : '0.25'
    session.arrows.down.style.opacity = dy > DEAD_ZONE_PX ? '1' : '0.25'
    session.arrows.left.style.opacity = dx < -DEAD_ZONE_PX ? '1' : '0.25'
    session.arrows.right.style.opacity = dx > DEAD_ZONE_PX ? '1' : '0.25'
  }

  const onFrame = (timestamp: number): void => {
    frameId = null
    if (!session) {
      return
    }
    if (!session.scroller.isConnected) {
      cancel()
      return
    }
    const elapsedMs = lastFrameTime === null ? 0 : timestamp - lastFrameTime
    lastFrameTime = timestamp
    const scroller = session.scroller
    const next = getMiddleClickAutoscrollScrollPosition({
      anchorX: session.anchorX,
      anchorY: session.anchorY,
      pointerX: session.pointerX,
      pointerY: session.pointerY,
      scrollLeft: scroller.scrollLeft,
      scrollTop: scroller.scrollTop,
      maxScrollLeft: scroller.scrollWidth - scroller.clientWidth,
      maxScrollTop: scroller.scrollHeight - scroller.clientHeight,
      elapsedMs
    })
    if (next) {
      scroller.scrollTop = next.scrollTop
      scroller.scrollLeft = next.scrollLeft
      updateArrows()
    }
    frameId = targetWindow.requestAnimationFrame(onFrame)
  }

  const onMouseDown = (event: MouseEvent): void => {
    if (session) {
      const wasMiddleButton = event.button === 1
      cancel()
      if (wasMiddleButton) {
        event.preventDefault()
        suppressMiddleFollowup = true
      }
      return
    }
    suppressMiddleFollowup = false
    if (event.button !== 1 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
      return
    }
    const scroller = findMiddleClickAutoscrollScroller(event.target)
    if (!scroller) {
      return
    }
    event.preventDefault()
    const { indicator, arrows } = createIndicator(event.clientX, event.clientY)
    session = {
      scroller,
      anchorX: event.clientX,
      anchorY: event.clientY,
      pointerX: event.clientX,
      pointerY: event.clientY,
      indicator,
      arrows
    }
    lastFrameTime = null
    frameId = targetWindow.requestAnimationFrame(onFrame)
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
    if (event.button !== 1) {
      return
    }
    if (session || suppressMiddleFollowup) {
      // Block the native follow-ups (Linux primary paste) of the autoscroll gesture.
      event.preventDefault()
    }
  }

  const onAuxClick = (event: MouseEvent): void => {
    if (event.button !== 1) {
      return
    }
    if (suppressMiddleFollowup) {
      suppressMiddleFollowup = false
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (session) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (session && event.key === 'Escape') {
      cancel()
      event.preventDefault()
      event.stopPropagation()
    }
  }

  const onBlur = (): void => {
    cancel()
  }

  const onVisibilityChange = (): void => {
    if (targetDocument.hidden) {
      cancel()
    }
  }

  targetWindow.addEventListener('mousedown', onMouseDown, { capture: true })
  targetWindow.addEventListener('mousemove', onMouseMove, { passive: true })
  targetWindow.addEventListener('mouseup', onMouseUp, { capture: true })
  targetWindow.addEventListener('auxclick', onAuxClick, { capture: true })
  targetWindow.addEventListener('keydown', onKeyDown, { capture: true })
  targetWindow.addEventListener('blur', onBlur)
  targetDocument.addEventListener('visibilitychange', onVisibilityChange)
  return () => {
    cancel()
    targetWindow.removeEventListener('mousedown', onMouseDown, { capture: true })
    targetWindow.removeEventListener('mousemove', onMouseMove)
    targetWindow.removeEventListener('mouseup', onMouseUp, { capture: true })
    targetWindow.removeEventListener('auxclick', onAuxClick, { capture: true })
    targetWindow.removeEventListener('keydown', onKeyDown, { capture: true })
    targetWindow.removeEventListener('blur', onBlur)
    targetDocument.removeEventListener('visibilitychange', onVisibilityChange)
  }
}

export function useMiddleClickAutoscroll(): void {
  useEffect(() => installMiddleClickAutoscroll(window), [])
}
