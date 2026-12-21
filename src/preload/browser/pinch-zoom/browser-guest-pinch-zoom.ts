import { webFrame, type IpcRenderer } from 'electron'
import {
  BROWSER_PINCH_ZOOM_CHANNEL,
  type BrowserPinchZoomCommand
} from '../../../shared/browser/guest-lifecycle/browser-pinch-zoom'

// Chromium's own limits for a page's scale.
const MAX_SCALE = process.platform === 'darwin' ? 3 : 4
const SETTLE_MS = 200
const SETTLE_TO_1X_BELOW = 1.05

function scrollsItself(target: EventTarget, { deltaX, deltaY }: WheelEvent): boolean {
  if (!(target instanceof Element) || [document.scrollingElement, document.body].includes(target)) {
    return false
  }
  const { overflowX, overflowY } = getComputedStyle(target)
  const hasRoom = (overflow: string, delta: number, position: number, range: number): boolean =>
    /^(auto|scroll)$/.test(overflow) && (delta < 0 ? position > 0 : delta > 0 && position < range)
  return (
    hasRoom(overflowY, deltaY, target.scrollTop, target.scrollHeight - target.clientHeight - 1) ||
    hasRoom(overflowX, deltaX, target.scrollLeft, target.scrollWidth - target.clientWidth - 1)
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
    scale = nextScale
    left = Math.max(0, Math.min(nextLeft, scale - 1))
    top = Math.max(0, Math.min(nextTop, scale - 1))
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
      event.ctrlKey ||
      event.defaultPrevented ||
      !event.cancelable ||
      event.composedPath().some((target) => scrollsItself(target, event))
    ) {
      return
    }
    event.preventDefault()
    const wantedLeft = left + event.deltaX / innerWidth
    const wantedTop = top + event.deltaY / innerHeight
    show(scale, wantedLeft, wantedTop)
    // What the view cannot take scrolls the page.
    scrollBy({
      left: ((wantedLeft - left) * innerWidth) / scale,
      top: ((wantedTop - top) * innerHeight) / scale,
      behavior: 'instant'
    })
  }
  const pinch = (event: WheelEvent & { wheelDeltaY?: number }): void => {
    if (!event.ctrlKey || !event.isTrusted) {
      return
    }
    // A pinch counts as a whole wheel notch but moves few pixels; a notch of real Ctrl+wheel moves a quarter or more.
    if (Math.abs(event.deltaY) * 4 >= Math.abs(event.wheelDeltaY ?? 0)) {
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
