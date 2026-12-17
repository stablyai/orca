export type BrowserFocusTarget = 'webview' | 'address-bar'

export type BrowserFocusRequestDetail = {
  pageId: string
  target: BrowserFocusTarget
}

export const ORCA_BROWSER_FOCUS_REQUEST_EVENT = 'orca:browser-focus-request'
export const ORCA_BROWSER_FOCUS_CANCEL_EVENT = 'orca:browser-focus-cancel'

const FOCUS_REQUEST_TTL_MS = 30_000

type PendingBrowserFocusRequest = {
  target: BrowserFocusTarget
  expiresAt: number
}

const pendingBrowserFocusByPageId = new Map<string, PendingBrowserFocusRequest>()
let expiredRequestCleanupTimer: ReturnType<typeof setTimeout> | null = null

function clearExpiredRequestCleanupTimerIfIdle(): void {
  if (pendingBrowserFocusByPageId.size > 0 || expiredRequestCleanupTimer === null) {
    return
  }
  clearTimeout(expiredRequestCleanupTimer)
  expiredRequestCleanupTimer = null
}

function purgeExpiredFocusRequests(now = Date.now()): void {
  for (const [pageId, request] of pendingBrowserFocusByPageId) {
    if (request.expiresAt <= now) {
      pendingBrowserFocusByPageId.delete(pageId)
    }
  }
  clearExpiredRequestCleanupTimerIfIdle()
}

function scheduleExpiredRequestCleanup(): void {
  if (expiredRequestCleanupTimer !== null || pendingBrowserFocusByPageId.size === 0) {
    return
  }
  let nextExpiresAt = Infinity
  for (const request of pendingBrowserFocusByPageId.values()) {
    nextExpiresAt = Math.min(nextExpiresAt, request.expiresAt)
  }
  expiredRequestCleanupTimer = setTimeout(
    () => {
      expiredRequestCleanupTimer = null
      purgeExpiredFocusRequests()
      scheduleExpiredRequestCleanup()
    },
    Math.max(0, nextExpiresAt - Date.now())
  )
}

export function queueBrowserFocusRequest(detail: BrowserFocusRequestDetail): void {
  const now = Date.now()
  purgeExpiredFocusRequests(now)
  // Keep requests through pane mounting, but expire removed page IDs from this module-level queue.
  pendingBrowserFocusByPageId.set(detail.pageId, {
    target: detail.target,
    expiresAt: now + FOCUS_REQUEST_TTL_MS
  })
  scheduleExpiredRequestCleanup()
}

/** Queue + announce so a mounting browser pane and live listeners both see the request. */
export function requestBrowserFocus(detail: BrowserFocusRequestDetail): void {
  queueBrowserFocusRequest(detail)
  window.dispatchEvent(new CustomEvent(ORCA_BROWSER_FOCUS_REQUEST_EVENT, { detail }))
}

export function consumeBrowserFocusRequest(pageId: string): BrowserFocusTarget | null {
  purgeExpiredFocusRequests()
  const pending = pendingBrowserFocusByPageId.get(pageId) ?? null
  if (!pending) {
    return null
  }
  pendingBrowserFocusByPageId.delete(pageId)
  clearExpiredRequestCleanupTimerIfIdle()
  return pending.target
}

/** Withdraw a page's queued request and stop retries a live pane started for it. */
export function cancelBrowserFocusRequest(pageId: string): void {
  if (pendingBrowserFocusByPageId.delete(pageId)) {
    clearExpiredRequestCleanupTimerIfIdle()
  }
  window.dispatchEvent(new CustomEvent(ORCA_BROWSER_FOCUS_CANCEL_EVENT, { detail: { pageId } }))
}

/** Page id a focus request or cancel event names; null for foreign events. */
export function readBrowserFocusEventPageId(event: Event): string | null {
  if (!(event instanceof CustomEvent)) {
    return null
  }
  const pageId: unknown = event.detail?.pageId
  return typeof pageId === 'string' ? pageId : null
}
