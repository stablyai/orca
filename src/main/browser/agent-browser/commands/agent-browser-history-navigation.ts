import type { WebContents } from 'electron'
import { redactBrowserMetadata } from '#shared/browser/browser-metadata-redaction'
import type { BrowserBackResult } from '#shared/browser/runtime/runtime-browser-contracts'
import { BrowserError } from '../../browser-error'

const HISTORY_NAVIGATION_TIMEOUT_MS = 5_000
const ERR_ABORTED = -3

/** Navigates Electron history in-process to avoid spawning the external agent-browser CLI per tap. */
export async function navigateWebContentsHistory(
  wc: WebContents | null | undefined,
  direction: 'back' | 'forward'
): Promise<BrowserBackResult> {
  if (!wc || wc.isDestroyed()) {
    throw new BrowserError('browser_no_tab', 'Tab is no longer available')
  }
  const canGo =
    direction === 'back' ? wc.navigationHistory.canGoBack() : wc.navigationHistory.canGoForward()
  if (canGo) {
    await new Promise<void>((resolve) => {
      let settled = false
      let frameCommitted = false
      let mainFrameCommitted = false
      const done = (): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        wc.removeListener('did-frame-navigate', onFrameNavigate)
        wc.removeListener('did-navigate-in-page', onInPageNavigate)
        wc.removeListener('did-finish-load', onFinishLoad)
        wc.removeListener('did-stop-loading', onStopLoading)
        wc.removeListener('did-fail-load', onFailLoad)
        wc.removeListener('destroyed', done)
        resolve()
      }
      // Require a frame commit before load-end events settle so cancelled outgoing loads cannot resolve with stale metadata.
      const onFrameNavigate = (
        _event: Electron.Event,
        _url: string,
        _httpResponseCode: number,
        _httpStatusText: string,
        isMainFrame: boolean
      ): void => {
        frameCommitted = true
        if (isMainFrame) {
          mainFrameCommitted = true
        }
      }
      const onFinishLoad = (): void => {
        if (mainFrameCommitted) {
          done()
        }
      }
      const onStopLoading = (): void => {
        if (frameCommitted) {
          done()
        }
      }
      const onInPageNavigate = (
        _event: Electron.Event,
        _url: string,
        isMainFrame: boolean
      ): void => {
        if (isMainFrame) {
          done()
        } else {
          // Subframe same-document traversals emit did-stop-loading right after, while an in-flight cross-document load keeps loading.
          frameCommitted = true
        }
      }
      // Ignore ERR_ABORTED from an earlier load cancelled by goBack/goForward, and ignore subframe failures.
      const onFailLoad = (
        _event: Electron.Event,
        errorCode: number,
        _errorDescription: string,
        _validatedUrl: string,
        isMainFrame: boolean
      ): void => {
        if (isMainFrame && errorCode !== ERR_ABORTED) {
          done()
        }
      }
      const timer = setTimeout(done, HISTORY_NAVIGATION_TIMEOUT_MS)
      timer.unref?.()
      wc.on('did-frame-navigate', onFrameNavigate)
      wc.on('did-navigate-in-page', onInPageNavigate)
      wc.on('did-finish-load', onFinishLoad)
      wc.on('did-stop-loading', onStopLoading)
      wc.on('did-fail-load', onFailLoad)
      wc.once('destroyed', done)
      if (direction === 'back') {
        wc.navigationHistory.goBack()
      } else {
        wc.navigationHistory.goForward()
      }
    })
  }
  if (wc.isDestroyed()) {
    throw new BrowserError('browser_no_tab', 'Tab is no longer available')
  }
  return redactBrowserMetadata({
    url: wc.getURL(),
    title: wc.getTitle(),
    ...(canGo ? {} : { moved: false })
  })
}
