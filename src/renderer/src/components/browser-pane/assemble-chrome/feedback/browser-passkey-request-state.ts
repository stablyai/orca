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

export function setBrowserPasskeyRequest(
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

export function clearAllBrowserPasskeyRequests(): void {
  if (passkeyRequestsByPageId.size === 0) {
    return
  }
  const pageIds = [...passkeyRequestsByPageId.keys()]
  passkeyRequestsByPageId.clear()
  for (const pageId of pageIds) {
    notifyPage(pageId)
  }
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
