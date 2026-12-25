import { webFrame, type IpcRenderer } from 'electron'
import {
  BROWSER_PINCH_ZOOM_CHANNEL,
  isTrackpadPinch,
  type BrowserPinchZoomCommand
} from '../../../shared/browser/guest-lifecycle/browser-pinch-zoom'
import {
  isVerticalScroller,
  isViewportScrollLocked,
  ownsHorizontalScroll
} from '../../history-swipe/history-swipe-wheel'

// Chromium's own limits for a page's scale.
const MAX_SCALE = process.platform === 'darwin' ? 3 : 4
const SETTLE_MS = 200
const SETTLE_TO_1X_BELOW = 1.05

/** Whether something inside the page can scroll that way before the view moves. */
function scrollsInside(event: WheelEvent): boolean {
  const inside = event.composedPath().filter((target) => target !== document.scrollingElement)
  return (
    ownsHorizontalScroll(inside, event.deltaX) ||
    inside.filter(isVerticalScroller).some((target) => {
      const range = target.scrollHeight - target.clientHeight
      const { display, flexDirection } = getComputedStyle(target)
      const reversed = display.endsWith('flex') && flexDirection === 'column-reverse'
      const top = target.scrollTop + (reversed ? range : 0)
      return event.deltaY < 0 ? top > 1 : event.deltaY > 0 && top < range - 1
    })
  )
}

/**
 * Chromium applies a webview's pinch zoom to the window around it, so Orca enlarges the webview element
 * instead: this picks the view, the element draws it. Inert until the element enables it.
 */
export function installBrowserGuestPinchZoom(
  ipc: Pick<IpcRenderer, 'on' | 'send' | 'sendToHost'>
): void {
  let held = false
  let scale = 1
  // The hidden part before the view, in viewport widths and heights.
  let left = 0
  let top = 0
  let settle: ReturnType<typeof setTimeout> | undefined

  const show = (nextScale: number, nextLeft: number, nextTop: number): void => {
    const wasZoomed = scale > 1
    const clampedLeft = Math.max(0, Math.min(nextLeft, nextScale - 1))
    const clampedTop = Math.max(0, Math.min(nextTop, nextScale - 1))
    if (nextScale === scale && clampedLeft === left && clampedTop === top) {
      return
    }
    scale = nextScale
    left = clampedLeft
    top = clampedTop
    ipc.sendToHost(BROWSER_PINCH_ZOOM_CHANNEL, scale, left, top)
    if (scale > 1 === wasZoomed) {
      return
    }
    ipc.send(BROWSER_PINCH_ZOOM_CHANNEL, scale > 1)
    // A blocking wheel listener slows scrolling, so it exists only while zoomed in.
    if (scale > 1) {
      window.addEventListener('wheel', pan, { passive: false })
    } else {
      window.removeEventListener('wheel', pan)
    }
  }
  const reset = (): void => {
    if (scale > 1) {
      show(1, 0, 0)
    }
  }
  const pan = (event: WheelEvent): void => {
    if (
      !event.isTrusted ||
      event.ctrlKey ||
      event.defaultPrevented ||
      !event.cancelable ||
      scrollsInside(event)
    ) {
      return
    }
    event.preventDefault()
    const wantedLeft = left + event.deltaX / innerWidth
    const wantedTop = top + event.deltaY / innerHeight
    show(scale, wantedLeft, wantedTop)
    const restLeft = wantedLeft - left
    const restTop = wantedTop - top
    // What the view cannot take scrolls the page, where the user could.
    scrollBy({
      left: restLeft && !isViewportScrollLocked('overflowX') ? (restLeft * innerWidth) / scale : 0,
      top: restTop && !isViewportScrollLocked('overflowY') ? (restTop * innerHeight) / scale : 0,
      behavior: 'instant'
    })
  }
  const pinch = (event: WheelEvent): void => {
    if (!event.isTrusted || !isTrackpadPinch(event)) {
      return
    }
    // A task later, so a page that handles the pinch itself has claimed it.
    setTimeout(() => {
      if (event.defaultPrevented || held) {
        return
      }
      const next = Math.max(
        1,
        Math.min(MAX_SCALE, scale * Math.exp((-event.deltaY * webFrame.getZoomFactor()) / 100))
      )
      const grown = next - scale
      show(
        next,
        left + (event.clientX / innerWidth) * grown,
        top + (event.clientY / innerHeight) * grown
      )
      clearTimeout(settle)
      settle = setTimeout(() => scale < SETTLE_TO_1X_BELOW && reset(), SETTLE_MS)
    })
  }

  ipc.on(BROWSER_PINCH_ZOOM_CHANNEL, (_event, command: BrowserPinchZoomCommand) => {
    if (command === 'enable') {
      // The last document may have crashed while zoomed.
      ipc.send(BROWSER_PINCH_ZOOM_CHANNEL, false)
      window.addEventListener('wheel', pinch, { capture: true, passive: true })
      // A page kept for Back would otherwise return with a view nothing draws.
      window.addEventListener('pagehide', reset)
      return
    }
    if (command !== 'reset') {
      held = command === 'hold'
    }
    reset()
  })
}
