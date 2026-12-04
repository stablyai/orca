import {
  BROWSER_GUEST_UNLOAD_TIMEOUT_MS,
  type BrowserGuestIdleDiscardToken
} from '../../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import { browserGuestActivity, reportBrowserGuestVisibility } from './browser-guest-activity'

/** Native destruction can arrive before the IPC reply, or survive a lost reply. */
export async function requestBrowserGuestDiscard(
  browserPageId: string,
  webview: Electron.WebviewTag,
  webContentsId: number,
  policyToken?: BrowserGuestIdleDiscardToken
): Promise<boolean> {
  let finish!: (discarded: boolean) => void
  const nativeRetirement = new Promise<boolean>((resolve) => {
    finish = resolve
  })
  const destroyed = (): void => finish(true)
  webview.addEventListener('destroyed', destroyed)
  const deadline = setTimeout(finish, BROWSER_GUEST_UNLOAD_TIMEOUT_MS + 1_000, false)
  try {
    return await Promise.race([
      nativeRetirement,
      window.api.browser.reserveGuestDiscard({ browserPageId, webContentsId, policyToken })
    ])
  } finally {
    clearTimeout(deadline)
    webview.removeEventListener('destroyed', destroyed)
  }
}

/** Main owns deadlines; the DOM owner makes the last synchronous visibility and local veto check. */
export function installBrowserGuestPageRetention(args: {
  isBlocked: (pageId: string) => boolean
  discard: (
    pageId: string,
    webview: Electron.WebviewTag,
    webContentsId: number,
    policyToken: BrowserGuestIdleDiscardToken
  ) => boolean | Promise<boolean>
}): () => void {
  const remove = window.api?.browser.onGuestIdleDiscardDue?.((request) => {
    void (async () => {
      let discarded = false
      try {
        const entry = browserGuestActivity.get(request.browserPageId)
        if (
          entry &&
          entry.visible === false &&
          entry.visibilityGeneration === request.generation &&
          entry.webview.getWebContentsId() === request.webContentsId &&
          !args.isBlocked(request.browserPageId)
        ) {
          discarded = await args.discard(
            request.browserPageId,
            entry.webview,
            request.webContentsId,
            request.policyToken
          )
        }
      } catch {
        // An unreadable or detached guest consumes this episode's attempt.
      } finally {
        if (!discarded) {
          window.api.browser.refuseGuestIdleDiscard?.(request)
        }
      }
    })()
  })
  for (const pageId of browserGuestActivity.keys()) {
    reportBrowserGuestVisibility(pageId)
  }
  return remove ?? (() => {})
}
