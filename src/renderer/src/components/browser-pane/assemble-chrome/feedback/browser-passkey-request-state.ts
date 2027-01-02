import { createBrowserPageNotices, useBrowserPageNotice } from './browser-page-notices'
import type { BrowserPasskeyRequestNotice } from '#shared/browser/prompts/browser-passkey-request'

const passkeyRequests = createBrowserPageNotices<BrowserPasskeyRequestNotice>()

function setBrowserPasskeyRequest(
  browserPageId: string,
  request: BrowserPasskeyRequestNotice | null
): void {
  const previous = passkeyRequests.get(browserPageId)
  if (previous?.requestId === request?.requestId && previous?.origin === request?.origin) {
    return
  }
  passkeyRequests.set(browserPageId, request)
}

export function clearBrowserPasskeyRequest(
  browserPageId: string,
  expectedRequestId?: number
): void {
  const current = passkeyRequests.get(browserPageId)
  if (!current) {
    return
  }
  if (expectedRequestId !== undefined && current.requestId !== expectedRequestId) {
    return
  }
  passkeyRequests.set(browserPageId, null)
}

export function registerBrowserPasskeyRequestIpcBridge(unsubs: (() => void)[]): void {
  let active = true
  const updatedSinceAttach = new Set<string>()
  const unsubscribe = window.api.browser.onPasskeyRequestChanged?.(({ browserPageId, request }) => {
    updatedSinceAttach.add(browserPageId)
    setBrowserPasskeyRequest(browserPageId, request)
  })
  if (!unsubscribe) {
    return
  }
  // Replay active notices so StrictMode/HMR/error-boundary remounts don't lose surviving banners.
  void window.api.browser
    .listPasskeyRequests?.()
    .then((events) => {
      if (!active) {
        return
      }
      for (const { browserPageId, request } of events) {
        if (!updatedSinceAttach.has(browserPageId)) {
          setBrowserPasskeyRequest(browserPageId, request)
        }
      }
    })
    .catch(() => {})
  unsubs.push(() => {
    active = false
    unsubscribe()
    passkeyRequests.clear()
  })
}

export function useBrowserPasskeyRequest(
  browserPageId: string
): BrowserPasskeyRequestNotice | null {
  return useBrowserPageNotice(passkeyRequests, browserPageId)
}
