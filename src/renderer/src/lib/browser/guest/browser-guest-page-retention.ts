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
  policyToken?: BrowserGuestIdleDiscardToken,
  recover?: () => void
): Promise<boolean> {
  let destroyed = false
  let retire!: () => void
  let finish!: (discarded: boolean) => void
  const nativeRetirement = new Promise<void>((resolve) => (retire = resolve))
  const onDestroyed = (): void => {
    destroyed = true
    retire()
  }
  webview.addEventListener('destroyed', onDestroyed)
  const timedOut = new Promise<boolean>((resolve) => (finish = resolve))
  const deadline = setTimeout(() => finish(false), BROWSER_GUEST_UNLOAD_TIMEOUT_MS + 1_000)
  let committed = false
  try {
    committed = await Promise.race([
      timedOut,
      nativeRetirement.then(() =>
        window.api.browser.acknowledgeGuestRemoval({ browserPageId, webContentsId })
      ),
      window.api.browser.reserveGuestDiscard({ browserPageId, webContentsId, policyToken })
    ])
    return committed
  } finally {
    clearTimeout(deadline)
    webview.removeEventListener('destroyed', onDestroyed)
    if (destroyed && !committed) {
      recover?.()
    }
  }
}

const hiddenPreviews = new Map<string, () => void>()

export function registerHiddenDocumentPreview(pageId: string, release: () => void): () => void {
  hiddenPreviews.set(pageId, release)
  return () => {
    if (hiddenPreviews.get(pageId) === release) {
      hiddenPreviews.delete(pageId)
    }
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
          entry.webview.getWebContentsId() === request.webContentsId
        ) {
          const release = hiddenPreviews.get(request.browserPageId)
          if (release) {
            if (
              (await window.api.browser.reserveGuestDiscard(request)) &&
              hiddenPreviews.get(request.browserPageId) === release &&
              browserGuestActivity.get(request.browserPageId) === entry &&
              entry.visibilityGeneration === request.generation &&
              entry.webview.getWebContentsId() === request.webContentsId &&
              entry.protectionReason === 'url'
            ) {
              release()
              discarded = true
            }
          } else if (!args.isBlocked(request.browserPageId)) {
            discarded = await args.discard(
              request.browserPageId,
              entry.webview,
              request.webContentsId,
              request.policyToken
            )
          }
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
