import { useCallback, useSyncExternalStore } from 'react'
import type { BrowserPasskeyRequestNotice } from '../../../../../../shared/browser/prompts/browser-passkey-request'

const passkeyRequestsByPageId = new Map<string, BrowserPasskeyRequestNotice>()
const listenersByPageId = new Map<string, Set<() => void>>()

function notifyPage(browserPageId: string): void {
  const listeners = listenersByPageId.get(browserPageId)
  if (!listeners) {
    return
  }
  for (const listener of listeners) {
    listener()
  }
}

function setBrowserPasskeyRequest(
  browserPageId: string,
  request: BrowserPasskeyRequestNotice | null
): void {
  const previous = passkeyRequestsByPageId.get(browserPageId) ?? null
  if (previous?.requestId === request?.requestId && previous?.origin === request?.origin) {
    return
  }
  if (request) {
    passkeyRequestsByPageId.set(browserPageId, request)
  } else {
    passkeyRequestsByPageId.delete(browserPageId)
  }
  notifyPage(browserPageId)
}

export function clearBrowserPasskeyRequest(
  browserPageId: string,
  expectedRequestId?: number
): void {
  const current = passkeyRequestsByPageId.get(browserPageId)
  if (!current) {
    return
  }
  if (expectedRequestId !== undefined && current.requestId !== expectedRequestId) {
    return
  }
  passkeyRequestsByPageId.delete(browserPageId)
  notifyPage(browserPageId)
}

function clearAllBrowserPasskeyRequests(): void {
  if (passkeyRequestsByPageId.size === 0) {
    return
  }
  const pageIds = [...passkeyRequestsByPageId.keys()]
  passkeyRequestsByPageId.clear()
  for (const pageId of pageIds) {
    notifyPage(pageId)
  }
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
    clearAllBrowserPasskeyRequests()
  })
}

export function useBrowserPasskeyRequest(
  browserPageId: string
): BrowserPasskeyRequestNotice | null {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      let bucket = listenersByPageId.get(browserPageId)
      if (!bucket) {
        bucket = new Set()
        listenersByPageId.set(browserPageId, bucket)
      }
      bucket.add(onStoreChange)
      return () => {
        bucket.delete(onStoreChange)
        if (bucket.size === 0 && listenersByPageId.get(browserPageId) === bucket) {
          listenersByPageId.delete(browserPageId)
        }
      }
    },
    [browserPageId]
  )
  const getSnapshot = useCallback(
    () => passkeyRequestsByPageId.get(browserPageId) ?? null,
    [browserPageId]
  )
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
