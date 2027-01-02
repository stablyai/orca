import { useSyncExternalStore } from 'react'
import { createListenerSet } from '#shared/collections/listener-set'

const liveBrowserUrlByTabId = new Map<string, string>()
const pendingParkedNavigationByTabId = new Map<string, string>()
const listeners = createListenerSet()

export function seedLiveBrowserUrl(browserTabId: string, initialUrl: string): void {
  if (!liveBrowserUrlByTabId.has(browserTabId)) {
    rememberLiveBrowserUrl(browserTabId, initialUrl)
  }
}

export function rememberLiveBrowserUrl(browserTabId: string, url: string): void {
  liveBrowserUrlByTabId.set(browserTabId, url)
  listeners.notify()
}

export function getLiveBrowserUrl(browserTabId: string): string | null {
  return liveBrowserUrlByTabId.get(browserTabId) ?? null
}

/** Records an explicit URL update made while a page's chrome is parked so reattach navigates in place. */
export function requestParkedBrowserPageNavigation(browserTabId: string, url: string): void {
  pendingParkedNavigationByTabId.set(browserTabId, url)
}

export function consumeParkedBrowserPageNavigation(browserTabId: string): string | null {
  const pending = pendingParkedNavigationByTabId.get(browserTabId) ?? null
  pendingParkedNavigationByTabId.delete(browserTabId)
  return pending
}

export function clearParkedBrowserPageNavigation(browserTabId: string): void {
  pendingParkedNavigationByTabId.delete(browserTabId)
}

/** For render, where a plain read would keep the page that was loaded before a typed address. */
export function useLiveBrowserUrl(browserTabId: string): string | null {
  return useSyncExternalStore(listeners.subscribe, () => getLiveBrowserUrl(browserTabId))
}

export function clearLiveBrowserUrl(browserTabId: string): void {
  liveBrowserUrlByTabId.delete(browserTabId)
  pendingParkedNavigationByTabId.delete(browserTabId)
  listeners.notify()
}
