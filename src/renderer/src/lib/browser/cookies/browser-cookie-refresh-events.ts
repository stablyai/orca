const sourceListeners = new Set<() => void>()
const activeKeys = new Set<string>()
const activeListeners = new Set<() => void>()

export const subscribeCookieRefreshSources = (fn: () => void): (() => void) => {
  sourceListeners.add(fn)
  return () => void sourceListeners.delete(fn)
}
export const notifyCookieRefreshSourcesChanged = (): void => sourceListeners.forEach((fn) => fn())
export const isCookieRefreshActive = (routeKey: string): boolean => activeKeys.has(routeKey)
export const subscribeCookieRefreshActive = (fn: () => void): (() => void) => {
  activeListeners.add(fn)
  return () => void activeListeners.delete(fn)
}
export function tryStartCookieRefresh(routeKey: string): boolean {
  if (activeKeys.has(routeKey)) {
    return false
  }
  activeKeys.add(routeKey)
  activeListeners.forEach((fn) => fn())
  return true
}
export const finishCookieRefreshActive = (routeKey: string): void => {
  if (activeKeys.delete(routeKey)) {
    activeListeners.forEach((fn) => fn())
  }
}
