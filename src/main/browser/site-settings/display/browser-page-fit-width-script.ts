import { BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN } from '../../../../shared/browser/site-settings/browser-site-permission'
import { errorMessage } from '../../../../shared/errors/error-message'

// Clear of Electron's 999, extension worlds, and 1207-1209/1998/1999 already used in Orca.
const FIT_WIDTH_WORLD_ID = 1_210

/**
 * Page-side script (run in an isolated world) that CSS-zooms the document down until it no longer
 * overflows the viewport width. Re-running replaces the previous install; false restores the page's own zoom.
 */
function browserPageFitWidthScript(enabled: boolean, expectedSite: string | null): string {
  return `(() => {
  const KEY = '__orcaFitWidth'
  if (${enabled}) {
    const p = location.protocol
    const site = p === 'file:' ? ${JSON.stringify(BROWSER_SITE_PERMISSION_LOCAL_FILES_ORIGIN)} : (p === 'http:' || p === 'https:') ? (location.hostname || null) : null
    if (!site || site !== ${JSON.stringify(expectedSite)}) return
    if (window[KEY]?.refit()) return
  }
  window[KEY]?.stop()
  delete window[KEY]
  if (!${enabled}) return
  const root = document.documentElement
  if (!root?.style) return
  const ownZoom = root.style.getPropertyValue('zoom')
  const ownPriority = root.style.getPropertyPriority('zoom')
  const restoreOwnZoom = () => {
    if (ownZoom) {
      root.style.setProperty('zoom', ownZoom, ownPriority)
    } else {
      root.style.removeProperty('zoom')
    }
  }
  const rescaleScroll = (from, to, x, y) => {
    if ((x !== 0 || y !== 0) && to !== from) {
      window.scrollTo({
        left: (x * to) / from,
        top: (y * to) / from,
        behavior: 'instant'
      })
    }
  }
  let stopped = false
  let frame = 0
  // Why: measure at the page's own zoom in one task so refits do not paint unfitted.
  const fit = () => {
    if (stopped || !root.isConnected) return
    const applied = Number.parseFloat(getComputedStyle(root).zoom) || 1
    const { scrollX, scrollY } = window
    restoreOwnZoom()
    const base = Number.parseFloat(getComputedStyle(root).zoom) || 1
    const box = document.scrollingElement || root
    const { clientWidth, scrollWidth } = box
    // Why: a hidden pane measures zero width; its next resize refits.
    const ratio = clientWidth > 0 && scrollWidth > 0 ? clientWidth / scrollWidth : 1
    const zoom = ratio < 0.99 ? base * ratio : base
    if (zoom !== base) {
      root.style.setProperty('zoom', String(zoom), 'important')
    }
    // Why: scroll offsets scale with zoom; restore instantly before clamping or smooth-scroll interferes.
    rescaleScroll(applied, zoom, scrollX, scrollY)
  }
  const schedule = () => {
    if (!stopped && !frame) {
      frame = requestAnimationFrame(() => {
        frame = 0
        if (!stopped) fit()
      })
    }
  }
  const onVisibilityChange = () => {
    if (!document.hidden) schedule()
  }
  window.addEventListener('resize', schedule)
  window.addEventListener('load', schedule)
  document.addEventListener('visibilitychange', onVisibilityChange)
  // Why: fonts.ready cannot be unsubscribed, so stop() relies on the stopped flag.
  document.fonts?.ready.then(schedule, () => {})
  Object.defineProperty(window, KEY, {
    configurable: true,
    value: {
      refit: () => {
        if (stopped || !root.isConnected) return false
        fit()
        return true
      },
      stop: () => {
        stopped = true
        cancelAnimationFrame(frame)
        frame = 0
        window.removeEventListener('resize', schedule)
        window.removeEventListener('load', schedule)
        document.removeEventListener('visibilitychange', onVisibilityChange)
        const applied = Number.parseFloat(getComputedStyle(root).zoom) || 1
        const { scrollX, scrollY } = window
        restoreOwnZoom()
        const base = Number.parseFloat(getComputedStyle(root).zoom) || 1
        rescaleScroll(applied, base, scrollX, scrollY)
      }
    }
  })
  fit()
})()`
}

/** Fits the page to the guest's width in an isolated world; false undoes it. */
export function fitGuestPageWidth(
  guest: Electron.WebContents,
  enabled: boolean,
  expectedSite: string | null = null
): void {
  guest
    .executeJavaScriptInIsolatedWorld(FIT_WIDTH_WORLD_ID, [
      { code: browserPageFitWidthScript(enabled, expectedSite) }
    ])
    .catch((error: unknown) => {
      if (guest.isDestroyed()) {
        return
      }
      console.warn('[browser-site-display] failed to fit the page width', {
        guestWebContentsId: guest.id,
        error: errorMessage(error)
      })
    })
}
