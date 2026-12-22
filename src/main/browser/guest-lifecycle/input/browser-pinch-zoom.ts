import type { WebContents } from 'electron'
import { BROWSER_PINCH_ZOOM_CHANNEL } from '../../../../shared/browser/guest-lifecycle/browser-pinch-zoom'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'

// A page that stopped answering cannot be captured either; a hidden window draws no frames.
const RESET_LIMIT_MS = 1_000
const HOST_FRAMES_LIMIT_MS = 250
export const TWO_FRAMES_SCRIPT =
  'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))'

type Page = Pick<WebContents, 'isDestroyed' | 'send'> & {
  hostWebContents: Pick<WebContents, 'executeJavaScript'> | null
}

/** Zoomed pages; `back` settles, and the entry goes, once the page has been drawn at 1x again. */
const zoomedPages = new WeakMap<object, { guest: Page; back: PromiseWithResolvers<void> }>()
/** `told` once a page was asked to stay at 1x, so a page nobody pinches gets no message. */
const holds = new WeakMap<object, { count: number; told?: Page }>()

function tellHeld(page: object): void {
  const hold = holds.get(page)
  const guest = zoomedPages.get(page)?.guest
  if (hold && guest) {
    hold.told = guest
    guest.send(BROWSER_PINCH_ZOOM_CHANNEL, 'hold')
  }
}

/** Follows which pages are zoomed in; once per app. */
export function listenForBrowserPinchZoom(ipcMain: {
  on: (channel: string, listener: (event: { sender: Page }, zoomed: unknown) => void) => unknown
}): void {
  ipcMain.on(BROWSER_PINCH_ZOOM_CHANNEL, async ({ sender }, zoomed: unknown) => {
    const last = zoomedPages.get(sender)
    if (zoomed === true) {
      zoomedPages.set(sender, { guest: sender, back: last?.back ?? Promise.withResolvers() })
      tellHeld(sender)
    } else if (last) {
      // capturePage copies the last drawn frame, which is still the zoomed one.
      const drawn = sender.hostWebContents?.executeJavaScript(TWO_FRAMES_SCRIPT)
      await withTimeout(Promise.resolve(drawn), HOST_FRAMES_LIMIT_MS, undefined)
      if (zoomedPages.get(sender) === last) {
        zoomedPages.delete(sender)
        last.back.resolve()
      }
    }
  })
}

/** Keeps a page at 1x while it is recorded or viewed elsewhere; returns the release. */
export function holdBrowserPinchZoom(page: object): () => void {
  const hold = holds.get(page) ?? { count: 0 }
  hold.count += 1
  holds.set(page, hold)
  tellHeld(page)
  return () => {
    hold.count -= 1
    if (hold.count === 0) {
      holds.delete(page)
      if (hold.told?.isDestroyed() === false) {
        hold.told.send(BROWSER_PINCH_ZOOM_CHANNEL, 'release')
      }
    }
  }
}

/** Runs `task` with the page drawn at 1x, and keeps it there until the task settles. */
export async function withoutBrowserPinchZoom<T>(page: object, task: () => Promise<T>): Promise<T> {
  const release = holdBrowserPinchZoom(page)
  try {
    const zoomed = zoomedPages.get(page)
    if (zoomed) {
      await withTimeout(zoomed.back.promise, RESET_LIMIT_MS, undefined)
    }
    return await task()
  } finally {
    release()
  }
}
