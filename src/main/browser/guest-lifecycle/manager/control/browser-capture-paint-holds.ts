import { webContents } from 'electron'
import { rendererPublicationThrottle } from '../../../../window/visibility/renderer-publication-throttle'
import type { BrowserGuestLoadErrors } from '../navigation/browser-guest-load-errors'
import type { BrowserGuestLookup } from '../registration/browser-guest-directory'

/** Keeps a page painting while frames are captured from it, even in a hidden or throttled window. */
export class BrowserCapturePaintHolds {
  private readonly holdsByRenderer = new Map<Electron.WebContents, Map<string, number>>()

  constructor(
    private readonly guests: Pick<BrowserGuestLookup, 'owningPageId' | 'rendererForPage'>,
    private readonly loadErrors: Pick<BrowserGuestLoadErrors, 'get'>
  ) {}

  isPageHeld(browserPageId: string): boolean {
    for (const holds of this.holdsByRenderer.values()) {
      if (holds.has(browserPageId)) {
        return true
      }
    }
    return false
  }

  // Non-capture commands only need the guest itself unthrottled; host paint stays parked.
  holdGuestActive(guestWebContentsId: number): () => void {
    const guest = webContents.fromId(guestWebContentsId)
    return guest && !guest.isDestroyed() ? rendererPublicationThrottle.acquire(guest) : () => {}
  }

  // Do not await the renderer: minimized or throttled windows must not stall frame capture.
  holdPaintForCapture(guestWebContentsId: number): () => void {
    const releaseGuestThrottle = this.holdGuestActive(guestWebContentsId)
    const browserPageId = this.guests.owningPageId(guestWebContentsId)
    const renderer = browserPageId ? this.guests.rendererForPage(browserPageId) : null
    if (!browserPageId || !renderer || renderer.isDestroyed()) {
      return releaseGuestThrottle
    }
    let pageHolds = this.holdsByRenderer.get(renderer)
    if (!pageHolds) {
      pageHolds = new Map()
      this.holdsByRenderer.set(renderer, pageHolds)
    }
    const holds = pageHolds.get(browserPageId) ?? 0
    pageHolds.set(browserPageId, holds + 1)
    if (holds === 0) {
      sendPaintHold(renderer, browserPageId, true)
    }
    let releaseThrottle = (): void => {}
    let released = false
    const release = (): void => {
      if (released) {
        return
      }
      released = true
      const remaining = (pageHolds.get(browserPageId) ?? 1) - 1
      if (remaining > 0) {
        pageHolds.set(browserPageId, remaining)
      } else {
        pageHolds.delete(browserPageId)
        if (pageHolds.size === 0) {
          this.holdsByRenderer.delete(renderer)
        }
        sendPaintHold(renderer, browserPageId, false)
      }
      releaseThrottle()
      releaseGuestThrottle()
    }
    try {
      // Lift throttling so capture retries do not wait on delayed parking changes.
      releaseThrottle = rendererPublicationThrottle.acquire(renderer)
    } catch (error) {
      release()
      throw error
    }
    return release
  }

  holdPaintForScreenshot(id: number): () => void {
    // The load failure overlay hides the webview. Chromium never completes those captures.
    if (this.loadErrors.get(id) && webContents.fromId(id)?.getType() === 'webview') {
      throw new Error('Cannot take a screenshot because the page failed to load.')
    }
    return this.holdPaintForCapture(id)
  }
}

// A paint hint must not fail the capture or command it accompanies; disposed frames throw.
function sendPaintHold(renderer: Electron.WebContents, browserPageId: string, held: boolean): void {
  if (renderer.isDestroyed()) {
    return
  }
  try {
    renderer.send('browser:capturePaintHold', { browserPageId, held })
  } catch {}
}
