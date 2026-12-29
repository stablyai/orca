/**
 * Runs serialized in the page's main world. Electron's BadgeManager forwards navigator.setAppBadge
 * and clearAppBadge straight to app-wide Browser::SetBadgeCount, overwriting Orca's own badge.
 */
export function installBrowserAppBadgeGuard(): void {
  const noop = (): Promise<undefined> => Promise.resolve(undefined)
  const override = (target: object, key: 'setAppBadge' | 'clearAppBadge'): void => {
    try {
      if (!(key in target)) {
        return
      }
    } catch {
      return
    }
    try {
      Object.defineProperty(target, key, {
        configurable: true,
        enumerable: true,
        writable: true,
        value: noop
      })
    } catch {
      try {
        ;(target as Record<string, unknown>)[key] = noop
      } catch {}
    }
  }
  const proto: object | undefined =
    typeof Navigator === 'function' ? Navigator.prototype : undefined
  if (proto) {
    override(proto, 'setAppBadge')
    override(proto, 'clearAppBadge')
  }
  if (typeof navigator === 'object' && navigator !== null) {
    for (const key of ['setAppBadge', 'clearAppBadge'] as const) {
      try {
        if (key in navigator && (navigator as unknown as Record<string, unknown>)[key] !== noop) {
          override(navigator, key)
        }
      } catch {}
    }
  }
}
