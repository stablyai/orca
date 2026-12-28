import { createListenerSet } from '../../../../../shared/collections/listener-set'

const sourceListeners = createListenerSet()
const activeKeys = new Set<string>()
const activeListeners = createListenerSet()

export const subscribeCookieRefreshSources = sourceListeners.subscribe
export const notifyCookieRefreshSourcesChanged = (): void => sourceListeners.notify()
export const isCookieRefreshActive = (routeKey: string): boolean => activeKeys.has(routeKey)
export const subscribeCookieRefreshActive = activeListeners.subscribe
export function tryStartCookieRefresh(routeKey: string): boolean {
  if (activeKeys.has(routeKey)) {
    return false
  }
  activeKeys.add(routeKey)
  activeListeners.notify()
  return true
}
export const finishCookieRefreshActive = (routeKey: string): void => {
  if (activeKeys.delete(routeKey)) {
    activeListeners.notify()
  }
}
