import {
  BROWSER_ANNOTATION_VIEWPORT_BRIDGE_WORLD_ID,
  buildBrowserAnnotationViewportBridgeScript
} from '../../../../../shared/browser/annotations/browser-annotation-viewport-bridge'
import type { BrowserAnnotationViewportBridgeOptions } from '../../../../../shared/browser/annotations/browser-annotation-viewport-bridge'

/** Tells a page's annotation overlay the pane's geometry, one write per page at a time. */
export class BrowserAnnotationViewportBridge {
  private readonly opsByPageId = new Map<string, Promise<unknown>>()

  forgetPage(browserPageId: string): void {
    this.opsByPageId.delete(browserPageId)
  }

  clear(): void {
    this.opsByPageId.clear()
  }

  async setAnnotationViewportBridge(
    browserTabId: string,
    options: BrowserAnnotationViewportBridgeOptions,
    resolveGuest: () => Electron.WebContents | null
  ): Promise<boolean> {
    const prev = this.opsByPageId.get(browserTabId) ?? Promise.resolve()
    const next = prev
      .catch(() => {})
      .then(() => {
        // Document invalidation retires queued geometry.
        if (this.opsByPageId.get(browserTabId) !== next) {
          return false
        }
        return this.apply(options, resolveGuest)
      })
    this.opsByPageId.set(browserTabId, next)
    try {
      return await next
    } finally {
      if (this.opsByPageId.get(browserTabId) === next) {
        this.opsByPageId.delete(browserTabId)
      }
    }
  }

  // Resolve after queueing: document and browsing guests may have changed while this op waited.
  private async apply(
    options: BrowserAnnotationViewportBridgeOptions,
    resolveGuest: () => Electron.WebContents | null
  ): Promise<boolean> {
    // The resolver owns stale cleanup; a healthy guest with mismatched ownership must stay alive.
    const guest = resolveGuest()
    if (!guest || guest.isDestroyed()) {
      return false
    }

    try {
      // Isolate the bridge token from page scripts.
      await guest.executeJavaScriptInIsolatedWorld(
        BROWSER_ANNOTATION_VIEWPORT_BRIDGE_WORLD_ID,
        [{ code: buildBrowserAnnotationViewportBridgeScript(options) }],
        false
      )
      return true
    } catch {
      return false
    }
  }
}
