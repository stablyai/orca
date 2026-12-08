/** Why written out: the sandboxed preload can't load shared chunks; the test pins it to the shared constant. */
export const PRELOAD_BROWSER_GUEST_WINDOW_CLOSE_CHANNEL = 'orca:guest-window-close'

/**
 * Runs serialized in the page's main world. The native close stays blocked: it destroyed the
 * guest under a live <webview> (#11763, #12040). Orca decides whether to close the tab instead.
 *
 * `writable` stays true on purpose. ES modules run in strict mode, where assigning a
 * non-writable property throws. Sites that install webview bridges (for example dsbridge)
 * assign `window.close` a shim at boot; with `writable: false` that throw aborts the whole
 * module graph and the SPA silently renders a blank page. Stock Chromium keeps `window.close`
 * writable ([LegacyUnforgeable]: non-configurable, writable), so those pages work in normal
 * browsers. Overwriting the property only forfeits the page's own close hook: the guarded
 * `requestClose` closure is unreachable from page code. `configurable: false` still refuses
 * `delete` and accessor conversion; value writes remain possible, exactly as on a stock
 * Chromium `window.close` (non-configurable, writable).
 */
export function installBrowserWindowCloseGuard(requestClose: () => void): void {
  const close = (): void => {
    requestClose()
  }
  try {
    Object.defineProperty(window, 'close', {
      configurable: false,
      enumerable: false,
      writable: true,
      value: close
    })
  } catch {
    try {
      window.close = close
    } catch {}
  }
}
