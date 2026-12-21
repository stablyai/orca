import {
  BROWSER_PINCH_ZOOM_CHANNEL,
  type BrowserPinchZoomCommand
} from '../../../../../../shared/browser/guest-lifecycle/browser-pinch-zoom'

const resets = new WeakMap<object, () => Promise<unknown>>()

/** Lets a pinch enlarge this webview inside its pane, which must clip it. */
export function enableBrowserPinchZoom(webview: Electron.WebviewTag): void {
  let drawn: Promise<unknown> = Promise.resolve()
  const send = async (command: BrowserPinchZoomCommand): Promise<void> => {
    // Fails while the guest is gone; a new one starts at 1x.
    await webview.send(BROWSER_PINCH_ZOOM_CHANNEL, command)
  }
  const clear = (): void => webview.style.setProperty('transform', '')
  webview.style.transformOrigin = '0 0'
  webview.addEventListener('dom-ready', () => void send('enable').catch(() => {}))
  webview.addEventListener('did-navigate', clear)
  webview.addEventListener('render-process-gone', clear)
  // The element hears only its own guest, so a page can zoom only its own tab.
  webview.addEventListener('ipc-message', ({ channel, args: [scale, left, top] }) => {
    if (channel === BROWSER_PINCH_ZOOM_CHANNEL && [scale, left, top].every(Number.isFinite)) {
      webview.style.transform =
        scale > 1 ? `translate(${-left * 100}%, ${-top * 100}%) scale(${scale})` : ''
    }
  })
  resets.set(webview, () => {
    if (webview.style.transform) {
      clear()
      void send('reset').catch(() => {})
      drawn = new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    }
    return drawn
  })
}

/** Returns a page to 1x at once; the promise settles when that has been drawn. */
export async function resetBrowserPinchZoom(webview: object): Promise<void> {
  await resets.get(webview)?.()
}
