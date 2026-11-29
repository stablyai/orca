import { useCallback, useSyncExternalStore } from 'react'
import { ORCA_BROWSER_BLANK_URL } from '../../../../../shared/browser/browser-blank-page'
import { normalizeBrowserNavigationUrl } from '../../../../../shared/browser/navigation/browser-url'

// Why 20s: outlasts the 15s timeout of the goto that follows an owner-pinned create, so a host that never reports cannot hide the New Tab page for good.
const REMOTE_BROWSER_PENDING_INITIAL_OPEN_MS = 20_000

const timersByPageId = new Map<string, ReturnType<typeof setTimeout>>()
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

/** Only an http(s) address this client asked a server page to open; blank and other schemes keep the New Tab page. */
export function isRemoteBrowserInitialOpenUrl(rawUrl: string | undefined): boolean {
  const url = rawUrl ? normalizeBrowserNavigationUrl(rawUrl) : null
  if (!url || url === ORCA_BROWSER_BLANK_URL) {
    return false
  }
  const { protocol } = new URL(url)
  return protocol === 'http:' || protocol === 'https:'
}

/** The page is opening the address it was created with, so its blank first reports are not a New Tab. */
export function markRemoteBrowserPendingInitialOpen(pageId: string): void {
  const previous = timersByPageId.get(pageId)
  if (previous !== undefined) {
    clearTimeout(previous)
  }
  timersByPageId.set(
    pageId,
    setTimeout(
      () => clearRemoteBrowserPendingInitialOpen(pageId),
      REMOTE_BROWSER_PENDING_INITIAL_OPEN_MS
    )
  )
  if (previous === undefined) {
    notify()
  }
}

export function clearRemoteBrowserPendingInitialOpen(pageId: string): void {
  const timer = timersByPageId.get(pageId)
  if (timer === undefined) {
    return
  }
  clearTimeout(timer)
  timersByPageId.delete(pageId)
  notify()
}

export function isRemoteBrowserPendingInitialOpen(pageId: string): boolean {
  return timersByPageId.has(pageId)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useRemoteBrowserPendingInitialOpen(pageId: string): boolean {
  const read = useCallback(() => isRemoteBrowserPendingInitialOpen(pageId), [pageId])
  return useSyncExternalStore(subscribe, read, read)
}
