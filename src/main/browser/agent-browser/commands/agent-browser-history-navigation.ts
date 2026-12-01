import type { WebContents } from 'electron'
import { redactBrowserMetadata } from '../../../../shared/browser/browser-metadata-redaction'
import type { BrowserBackResult } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import { BrowserError } from '../../browser-error'

const HISTORY_NAVIGATION_TIMEOUT_MS = 5_000

/** Navigates Electron history in-process to avoid spawning the external agent-browser CLI per tap. */
export async function navigateWebContentsHistory(
  wc: WebContents | null | undefined,
  direction: 'back' | 'forward'
): Promise<BrowserBackResult> {
  if (!wc) {
    throw new BrowserError('browser_no_tab', 'Tab is no longer available')
  }
  const canGo =
    direction === 'back' ? wc.navigationHistory.canGoBack() : wc.navigationHistory.canGoForward()
  if (canGo) {
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        wc.removeListener('did-navigate', done)
        wc.removeListener('did-navigate-in-page', done)
        wc.removeListener('did-finish-load', done)
        wc.removeListener('did-fail-load', done)
        wc.removeListener('destroyed', done)
        resolve()
      }
      const timer = setTimeout(done, HISTORY_NAVIGATION_TIMEOUT_MS)
      timer.unref?.()
      wc.once('did-navigate', done)
      wc.once('did-navigate-in-page', done)
      wc.once('did-finish-load', done)
      wc.once('did-fail-load', done)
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
  return redactBrowserMetadata({ url: wc.getURL(), title: wc.getTitle() })
}
