/**
 * Runs serialized in the page's main world. Electron forwards a page's badge calls to the
 * app-wide badge, overwriting Orca's own count. The methods stay, so sites keep working.
 */
export function installBrowserAppBadgeGuard(): void {
  const ignoreBadge = (): Promise<void> => Promise.resolve()
  try {
    for (const method of ['setAppBadge', 'clearAppBadge']) {
      // Insecure pages have no badge methods.
      if (method in Navigator.prototype) {
        Object.defineProperty(Navigator.prototype, method, {
          configurable: true,
          enumerable: true,
          writable: true,
          value: ignoreBadge
        })
      }
    }
  } catch {}
}
